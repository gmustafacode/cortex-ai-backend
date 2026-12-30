import mongoose from "mongoose";
import User from "../models/user.model.js";
import { ROLES } from "../lib/rbac.js";
import { logAudit } from "./audit.service.js";

let mutationMutex = Promise.resolve();

async function withSuperAdminLock(fn) {
    const prev = mutationMutex;
    let release;
    mutationMutex = new Promise((r) => {
        release = r;
    });
    await prev.catch(() => {});
    try {
        return await fn();
    } finally {
        release();
    }
}

async function runInOptionalTransaction(fn) {
    if (mongoose.connection.readyState !== 1) {
        return fn(null);
    }
    let session = null;
    try {
        session = await mongoose.startSession();
        let result;
        await session.withTransaction(async () => {
            result = await fn(session);
        });
        return result;
    } catch (err) {
        // Standalone MongoDB servers (without replica set) throw code 20 / IllegalOperation on transactions.
        // Fall back safely inside the serialized `withSuperAdminLock` mutex when transactions aren't supported.
        if (err?.code === 20 || /Transaction numbers are only allowed on a replica set/i.test(err?.message || "")) {
            return fn(null);
        }
        throw err;
    } finally {
        if (session) await session.endSession().catch(() => {});
    }
}

function isUserActive(u) {
    return u && u.status === "active" && u.isActive !== false && u.isBlocked !== true;
}

async function countOtherActiveSuperAdmins(excludeUserId, session = null) {
    const query = User.countDocuments({
        _id: { $ne: excludeUserId },
        role: ROLES.SUPER_ADMIN,
        status: "active",
        isActive: { $ne: false },
        isBlocked: { $ne: true },
    });
    if (session) query.session(session);
    return query;
}

/**
 * Enforces ALL Phase 12 Super Admin role safety invariants inside a lock + optional transaction:
 * 1. Super Admin cannot delete, deactivate, suspend, block, or demote themselves (even if other Super Admins exist).
 * 2. At least one active Super Admin must ALWAYS remain in the system.
 * 3. Multiple Super Admins can manage ANOTHER Super Admin when > 1 active Super Admin remains.
 * 4. Rejected prohibited attempts are audited immediately.
 */
export async function executeSafeSuperAdminUserMutation({
    req,
    actingUser,
    targetUserId,
    operation, // "delete" | "role_change" | "status_change"
    mutate, // async ({ target, session }) => result
}) {
    const actorId = String(actingUser?._id || "");
    const targetId = String(targetUserId || "");

    const block = async (code, message, status = 400, extra = {}) => {
        if (req) {
            await logAudit({
                req,
                action: "admin.prohibited_action_blocked",
                resourceType: "user",
                resourceId: targetId,
                metadata: { operation, code, message, ...extra },
            }).catch(() => {});
        }
        const err = new Error(message);
        err.code = code;
        err.status = status;
        throw err;
    };

    return withSuperAdminLock(async () => {
        return runInOptionalTransaction(async (session) => {
            const targetQuery = User.findById(targetId);
            if (session) targetQuery.session(session);
            const target = await targetQuery;
            if (!target) {
                const err = new Error("User not found.");
                err.code = "USER_NOT_FOUND";
                err.status = 404;
                throw err;
            }

            const isSelf = actorId === String(target._id);
            const targetIsSuperAdmin = target.role === ROLES.SUPER_ADMIN;

            if (isSelf) {
                if (operation === "delete") {
                    await block("SELF_DELETE_FORBIDDEN", "A Super Admin cannot delete their own account.", 403);
                }
                if (operation === "status_change") {
                    await block("SELF_DEACTIVATE_FORBIDDEN", "A Super Admin cannot deactivate, suspend, or block their own account.", 403);
                }
                if (operation === "role_change") {
                    await block("SELF_DEMOTE_FORBIDDEN", "A Super Admin cannot change or demote their own role.", 403);
                }
            }

            // If target is currently an active Super Admin and mutation would remove their active Super Admin status:
            if (targetIsSuperAdmin && isUserActive(target)) {
                const otherActive = await countOtherActiveSuperAdmins(target._id, session);
                if (otherActive < 1) {
                    await block(
                        "LAST_SUPER_ADMIN_PROTECTED",
                        "Cannot remove, demote, or deactivate the last active Super Admin. Promote another administrator first.",
                        409
                    );
                }
            }

            return mutate({ target, session });
        });
    });
}
