import express from "express";
import mongoose from "mongoose";
import authMiddleware from "../middleware/auth.js";
import { authorizeRoles } from "../middleware/rbac.js";
import { ROLES, WORKSPACE_ROLES, PERMISSIONS, isValidRole, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import User from "../models/user.model.js";
import Workspace from "../models/workspace.model.js";
import Subscription from "../models/subscription.model.js";
import Plan from "../models/plan.model.js";
import Payment from "../models/payment.model.js";
import Coupon from "../models/coupon.model.js";
import Role from "../models/role.model.js";
import AuditLog from "../models/auditLog.model.js";
import Post from "../models/post.model.js";
import ScheduledPost from "../models/scheduledPost.model.js";
import PublishingLog from "../models/publishingLog.model.js";
import SocialAccount from "../models/socialAccount.model.js";
import GlobalSetting from "../models/globalSetting.model.js";
import UsageCounter from "../models/usageCounter.model.js";
import { getPlatforms, updatePlatformStatus } from "../controllers/platform.controller.js";
import { getConfiguredProviders } from "../services/aiProvider.service.js";
import { logAudit } from "../services/audit.service.js";
import {
    PLAN_CATALOG,
    getAllPlans,
    getPlanDefinition,
    getOrCreateSubscription,
    getUsageSummary,
    setUserQuotaOverride,
    resetWorkspaceUsage,
    seedDefaultPlans,
} from "../services/quota.service.js";

const router = express.Router();

// Strictly SUPER_ADMIN only — fails closed
router.use(authMiddleware, authorizeRoles(ROLES.SUPER_ADMIN));

router.get("/overview", async (_req, res) => {
    try {
        await seedDefaultPlans();
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        const [
            totalUsers,
            activeUsers,
            suspendedUsers,
            blockedUsers,
            newRegistrations30d,
            workspaces,
            connectedAccounts,
            totalPosts,
            postsPublished,
            postsPending,
            postsFailed,
            subscriptionsByPlan,
            activeSubscriptions,
            paidPayments,
            failedPayments,
            platformBreakdown,
            recentAuditLogs,
        ] = await Promise.all([
            User.countDocuments({}),
            User.countDocuments({ status: "active", isBlocked: { $ne: true } }),
            User.countDocuments({ status: "suspended" }),
            User.countDocuments({ $or: [{ status: "blocked" }, { isBlocked: true }] }),
            User.countDocuments({ createdAt: { $gte: thirtyDaysAgo } }),
            Workspace.countDocuments({}),
            SocialAccount.countDocuments({ isConnected: true }),
            Post.countDocuments({}),
            ScheduledPost.countDocuments({ status: "published" }),
            ScheduledPost.countDocuments({ status: { $in: ["pending", "scheduled", "awaiting_approval"] } }),
            ScheduledPost.countDocuments({ status: { $in: ["failed", "needs_action"] } }),
            Subscription.aggregate([{ $group: { _id: "$plan", count: { $sum: 1 } } }]),
            Subscription.find({ status: { $in: ["active", "trialing"] }, isComplimentary: { $ne: true } }).lean(),
            Payment.aggregate([{ $match: { status: "paid" } }, { $group: { _id: null, totalCents: { $sum: "$amountCents" }, count: { $sum: 1 } } }]),
            Payment.countDocuments({ status: "failed" }),
            SocialAccount.aggregate([{ $match: { isConnected: true } }, { $group: { _id: "$platform", count: { $sum: 1 } } }]),
            AuditLog.find({}).sort({ createdAt: -1 }).limit(15).lean(),
        ]);

        const plans = await getAllPlans({ includeInactive: true });
        const planMap = new Map(plans.map((p) => [p.id, p]));
        let mrrCents = 0;
        for (const sub of activeSubscriptions) {
            if (typeof sub.customPricingCents === "number") {
                mrrCents += sub.billingCycle === "yearly" ? Math.round(sub.customPricingCents / 12) : sub.customPricingCents;
            } else {
                const planDef = planMap.get(sub.plan) || PLAN_CATALOG[sub.plan];
                if (planDef) {
                    mrrCents += sub.billingCycle === "yearly"
                        ? Math.round((planDef.priceYearlyCents || 0) / 12)
                        : (planDef.priceMonthlyCents || 0);
                }
            }
        }

        res.json({
            success: true,
            metrics: {
                users: totalUsers,
                activeUsers,
                inactiveUsers: suspendedUsers + blockedUsers,
                suspendedUsers,
                blockedUsers,
                newRegistrations30d,
                workspaces,
                connectedAccounts,
                totalPosts,
                postsPublished,
                postsPending,
                postsNeedsAction: postsFailed,
                mrrCents,
                arrCents: mrrCents * 12,
                totalRevenueCents: paidPayments[0]?.totalCents || 0,
                paidTransactions: paidPayments[0]?.count || 0,
                failedPayments,
            },
            subscriptionsByPlan: Object.fromEntries(subscriptionsByPlan.map((s) => [s._id, s.count])),
            platformUsage: Object.fromEntries(platformBreakdown.map((p) => [p._id, p.count])),
            recentActivities: recentAuditLogs,
            health: {
                database: mongoose.connection.readyState === 1 ? "connected" : "disconnected",
                uptimeSeconds: Math.round(process.uptime()),
                memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
                aiProviders: getConfiguredProviders(),
            },
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ─── User Management ────────────────────────────────────────────────────────
router.get("/users", async (req, res) => {
    try {
        const page = Math.max(1, Number(req.query.page) || 1);
        const limit = Math.min(100, Number(req.query.limit) || 25);
        const search = String(req.query.search || "").trim();
        const status = String(req.query.status || "").trim();
        const role = String(req.query.role || "").trim().toUpperCase();

        const filter = {};
        if (search) {
            filter.$or = [
                { name: { $regex: search, $options: "i" } },
                { email: { $regex: search, $options: "i" } },
            ];
        }
        if (["active", "suspended", "blocked"].includes(status)) filter.status = status;
        if (role && isValidRole(role)) filter.role = role;

        const [users, total] = await Promise.all([
            User.find(filter).select("-password").sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
            User.countDocuments(filter),
        ]);

        const ownerIds = users.map((u) => resolveWorkspaceOwnerId(u));
        const subs = await Subscription.find({ workspaceOwnerId: { $in: ownerIds } }).lean();
        const subMap = new Map(subs.map((s) => [s.workspaceOwnerId, s]));

        const enriched = users.map((u) => ({
            ...u,
            subscription: subMap.get(resolveWorkspaceOwnerId(u)) || null,
        }));

        res.json({ success: true, users: enriched, pagination: { page, limit, total } });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/users/:id", async (req, res) => {
    try {
        const user = await User.findById(req.params.id).select("-password").lean();
        if (!user) return res.status(404).json({ success: false, message: "User not found." });
        const ownerId = resolveWorkspaceOwnerId(user);
        const [accounts, subscription, usage, postsCount, payments, logs] = await Promise.all([
            SocialAccount.find({ userId: { $in: [String(user._id), ownerId] } })
                .select("-encryptedAccessToken -encryptedRefreshToken -accessToken -refreshToken")
                .lean(),
            getOrCreateSubscription(ownerId),
            getUsageSummary(ownerId),
            Post.countDocuments({ userId: { $in: [String(user._id), ownerId] } }),
            Payment.find({ workspaceOwnerId: ownerId }).sort({ createdAt: -1 }).limit(25).lean(),
            AuditLog.find({ $or: [{ actorUserId: String(user._id) }, { resourceId: String(user._id) }] })
                .sort({ createdAt: -1 })
                .limit(25)
                .lean(),
        ]);
        res.json({
            success: true,
            user,
            accounts,
            subscription,
            usage,
            postsCount,
            payments,
            activityHistory: logs,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/users/:id", async (req, res) => {
    try {
        const allowed = {};
        if (typeof req.body.name === "string" && req.body.name.trim()) allowed.name = req.body.name.trim();
        if (typeof req.body.email === "string" && req.body.email.trim()) allowed.email = req.body.email.trim().toLowerCase();
        if (typeof req.body.workspaceRole === "string") allowed.workspaceRole = req.body.workspaceRole;
        if (Array.isArray(req.body.customPermissions)) allowed.customPermissions = req.body.customPermissions;
        if (Array.isArray(req.body.allowedPlatforms)) allowed.allowedPlatforms = req.body.allowedPlatforms;
        if (Array.isArray(req.body.disabledPlatforms)) allowed.disabledPlatforms = req.body.disabledPlatforms;
        if (req.body.customRoleId !== undefined) allowed.customRoleId = req.body.customRoleId || null;

        const user = await User.findByIdAndUpdate(req.params.id, { $set: allowed }, { new: true }).select("-password");
        if (!user) return res.status(404).json({ success: false, message: "User not found." });
        await logAudit({ req, action: "admin.user_update", resourceType: "user", resourceId: user._id, metadata: allowed });
        res.json({ success: true, user });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/users/:id/status", async (req, res) => {
    try {
        const { status: rawStatus, isActive: rawIsActive, reason } = req.body || {};
        let targetStatus = rawStatus;
        if (targetStatus === undefined && typeof rawIsActive === "boolean") {
            targetStatus = rawIsActive ? "active" : "deactivated";
        }
        if (!["active", "suspended", "blocked", "deactivated", "inactive"].includes(targetStatus)) {
            return res.status(400).json({
                success: false,
                message: "status must be active, suspended, blocked, or deactivated.",
            });
        }

        const isDeactivated = targetStatus === "deactivated" || targetStatus === "inactive";
        const dbStatus = isDeactivated ? "suspended" : targetStatus;
        const update = {
            status: dbStatus,
            isActive: dbStatus === "active",
            isBlocked: dbStatus === "blocked",
            blockedReason:
                dbStatus === "blocked"
                    ? reason || "Blocked by administrator"
                    : isDeactivated
                        ? reason || "Deactivated by administrator"
                        : null,
            blockedAt: dbStatus === "blocked" ? new Date() : null,
            suspendedAt: dbStatus === "suspended" ? new Date() : null,
            deactivatedAt: isDeactivated ? new Date() : null,
        };
        const user = await User.findByIdAndUpdate(req.params.id, { $set: update }, { new: true }).select("-password");
        if (!user) return res.status(404).json({ success: false, message: "User not found." });
        await logAudit({
            req,
            action: `admin.user_${isDeactivated ? "deactivated" : dbStatus}`,
            resourceType: "user",
            resourceId: user._id,
            metadata: { reason, isActive: update.isActive },
        });
        res.json({ success: true, user });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/users/:id/role", async (req, res) => {
    try {
        const role = String(req.body.role || "").toUpperCase();
        if (!isValidRole(role)) return res.status(400).json({ success: false, message: "Invalid role." });
        const update = { role, roleGrantedBy: String(req.user._id), roleChangedAt: new Date() };
        if (req.body.workspaceRole && WORKSPACE_ROLES[req.body.workspaceRole]) {
            update.workspaceRole = req.body.workspaceRole;
        }
        if (req.body.customRoleId !== undefined) {
            update.customRoleId = req.body.customRoleId || null;
        }
        const user = await User.findByIdAndUpdate(req.params.id, { $set: update }, { new: true }).select("-password");
        if (!user) return res.status(404).json({ success: false, message: "User not found." });
        await logAudit({ req, action: "admin.user_role_change", resourceType: "user", resourceId: user._id, metadata: update });
        res.json({ success: true, user });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.delete("/users/:id", async (req, res) => {
    try {
        if (String(req.params.id) === String(req.user._id)) {
            return res.status(400).json({ success: false, message: "Super Admin cannot delete their own account." });
        }
        const target = await User.findById(req.params.id);
        if (!target) return res.status(404).json({ success: false, message: "User not found." });
        if (target.role === ROLES.SUPER_ADMIN) {
            const count = await User.countDocuments({ role: ROLES.SUPER_ADMIN });
            if (count <= 1) {
                return res.status(400).json({ success: false, message: "Cannot delete the last SUPER_ADMIN." });
            }
        }
        await User.deleteOne({ _id: target._id });
        await logAudit({ req, action: "admin.user_delete", resourceType: "user", resourceId: target._id, metadata: { email: target.email } });
        res.json({ success: true, deletedUserId: target._id });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ─── Admin Posting Quota & Unlimited Override Controls ──────────────────────
router.patch("/users/:id/quota", async (req, res) => {
    try {
        const user = await User.findById(req.params.id).select("-password");
        if (!user) return res.status(404).json({ success: false, message: "User not found." });
        const ownerId = resolveWorkspaceOwnerId(user);
        const subscription = await setUserQuotaOverride(ownerId, req.body || {}, req.user._id);
        if (Array.isArray(req.body.allowedPlatforms) || Array.isArray(req.body.disabledPlatforms)) {
            await User.updateOne(
                { _id: user._id },
                {
                    $set: {
                        ...(Array.isArray(req.body.allowedPlatforms) ? { allowedPlatforms: req.body.allowedPlatforms } : {}),
                        ...(Array.isArray(req.body.disabledPlatforms) ? { disabledPlatforms: req.body.disabledPlatforms } : {}),
                    },
                }
            );
        }
        await logAudit({
            req,
            action: "admin.quota_override",
            resourceType: "subscription",
            resourceId: ownerId,
            metadata: req.body,
        });
        const usage = await getUsageSummary(ownerId);
        res.json({ success: true, subscription, usage });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/users/:id/quota/reset", async (req, res) => {
    try {
        const user = await User.findById(req.params.id).lean();
        if (!user) return res.status(404).json({ success: false, message: "User not found." });
        const ownerId = resolveWorkspaceOwnerId(user);
        const result = await resetWorkspaceUsage(ownerId);
        await logAudit({ req, action: "admin.quota_reset", resourceType: "subscription", resourceId: ownerId });
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ─── Workspaces & Subscriptions ─────────────────────────────────────────────
router.get("/workspaces", async (_req, res) => {
    try {
        const workspaces = await Workspace.find({}).sort({ createdAt: -1 }).limit(100).lean();
        res.json({ success: true, workspaces });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/subscriptions", async (_req, res) => {
    try {
        const subs = await Subscription.find({}).sort({ updatedAt: -1 }).limit(200).lean();
        res.json({ success: true, subscriptions: subs });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/subscriptions/:workspaceOwnerId", async (req, res) => {
    try {
        const plan = String(req.body.plan || "").toLowerCase();
        const planDef = await getPlanDefinition(plan);
        if (!planDef) return res.status(400).json({ success: false, message: "Invalid plan." });

        const update = {
            plan,
            limits: req.body.limits || planDef.limits,
            status: req.body.status || "active",
            unlimitedPosts: typeof req.body.unlimitedPosts === "boolean" ? req.body.unlimitedPosts : Boolean(planDef.limits?.unlimitedPosts),
            unlimitedAi: typeof req.body.unlimitedAi === "boolean" ? req.body.unlimitedAi : Boolean(planDef.limits?.unlimitedAi),
            isComplimentary: Boolean(req.body.isComplimentary),
            grantedByAdmin: String(req.user._id),
            lastSyncedAt: new Date(),
        };
        if (req.body.currentPeriodEnd) update.currentPeriodEnd = new Date(req.body.currentPeriodEnd);
        if (typeof req.body.customPricingCents === "number") update.customPricingCents = req.body.customPricingCents;

        const sub = await Subscription.findOneAndUpdate(
            { workspaceOwnerId: req.params.workspaceOwnerId },
            { $set: update },
            { upsert: true, new: true }
        );
        await logAudit({
            req,
            action: "admin.subscription_update",
            resourceType: "subscription",
            resourceId: req.params.workspaceOwnerId,
            metadata: update,
        });
        res.json({ success: true, subscription: sub });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ─── Configurable Plans CRUD ────────────────────────────────────────────────
router.get("/plans", async (_req, res) => {
    try {
        await seedDefaultPlans();
        const plans = await getAllPlans({ includeInactive: true });
        res.json({ success: true, plans });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/plans", async (req, res) => {
    try {
        const id = String(req.body.id || req.body.name || "").toLowerCase().replace(/[^a-z0-9_-]/g, "");
        if (!id) return res.status(400).json({ success: false, message: "Plan id is required." });
        const plan = await Plan.findOneAndUpdate(
            { id },
            { $set: { ...req.body, id } },
            { upsert: true, new: true }
        );
        await logAudit({ req, action: "admin.plan_upsert", resourceType: "plan", resourceId: id });
        res.json({ success: true, plan });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/plans/:id", async (req, res) => {
    try {
        const plan = await Plan.findOneAndUpdate({ id: req.params.id }, { $set: req.body }, { new: true });
        if (!plan) return res.status(404).json({ success: false, message: "Plan not found." });
        await logAudit({ req, action: "admin.plan_update", resourceType: "plan", resourceId: req.params.id });
        res.json({ success: true, plan });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ─── Custom Roles & Permissions CRUD ────────────────────────────────────────
router.get("/roles", async (_req, res) => {
    try {
        const roles = await Role.find({}).sort({ createdAt: -1 }).lean();
        res.json({ success: true, roles, availablePermissions: PERMISSIONS, workspaceRoles: WORKSPACE_ROLES });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/roles", async (req, res) => {
    try {
        const name = String(req.body.name || "").trim();
        const slug = String(req.body.slug || name).toLowerCase().replace(/[^a-z0-9_-]/g, "-");
        if (!name || !slug) return res.status(400).json({ success: false, message: "Role name is required." });
        const role = await Role.create({
            name,
            slug,
            description: req.body.description || "",
            scope: req.body.scope || "organization",
            workspaceOwnerId: req.body.workspaceOwnerId || null,
            permissions: Array.isArray(req.body.permissions) ? req.body.permissions : [],
            restrictedFeatures: Array.isArray(req.body.restrictedFeatures) ? req.body.restrictedFeatures : [],
            createdBy: String(req.user._id),
        });
        await logAudit({ req, action: "admin.role_create", resourceType: "role", resourceId: role._id, metadata: { name, slug } });
        res.status(201).json({ success: true, role });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/roles/:id", async (req, res) => {
    try {
        const role = await Role.findByIdAndUpdate(req.params.id, { $set: req.body }, { new: true });
        if (!role) return res.status(404).json({ success: false, message: "Role not found." });
        await logAudit({ req, action: "admin.role_update", resourceType: "role", resourceId: role._id });
        res.json({ success: true, role });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.delete("/roles/:id", async (req, res) => {
    try {
        const role = await Role.findById(req.params.id);
        if (!role) return res.status(404).json({ success: false, message: "Role not found." });
        if (role.isSystem) return res.status(400).json({ success: false, message: "System roles cannot be deleted." });
        await User.updateMany({ customRoleId: role._id }, { $set: { customRoleId: null } });
        await Role.deleteOne({ _id: role._id });
        await logAudit({ req, action: "admin.role_delete", resourceType: "role", resourceId: role._id });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ─── Payments, Coupons & Publishing Logs ────────────────────────────────────
router.get("/payments", async (req, res) => {
    try {
        const filter = {};
        if (req.query.status) filter.status = String(req.query.status);
        if (req.query.provider) filter.provider = String(req.query.provider);
        const payments = await Payment.find(filter).sort({ createdAt: -1 }).limit(100).lean();
        res.json({ success: true, payments });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/coupons", async (_req, res) => {
    try {
        const coupons = await Coupon.find({}).sort({ createdAt: -1 }).lean();
        res.json({ success: true, coupons });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/coupons", async (req, res) => {
    try {
        const coupon = await Coupon.create({
            ...req.body,
            code: String(req.body.code || "").toUpperCase().trim(),
            createdBy: String(req.user._id),
        });
        await logAudit({ req, action: "admin.coupon_create", resourceType: "coupon", resourceId: coupon.code });
        res.status(201).json({ success: true, coupon });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/publishing-logs", async (req, res) => {
    try {
        const filter = {};
        if (req.query.platform) filter.platform = String(req.query.platform);
        if (req.query.status) filter.status = String(req.query.status);
        const logs = await PublishingLog.find(filter).sort({ createdAt: -1 }).limit(150).lean();
        res.json({ success: true, logs });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/audit-logs", async (req, res) => {
    try {
        const limit = Math.min(200, Number(req.query.limit) || 50);
        const filter = {};
        if (req.query.action) filter.action = String(req.query.action);
        const logs = await AuditLog.find(filter).sort({ createdAt: -1 }).limit(limit).lean();
        res.json({ success: true, logs });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/settings", async (_req, res) => {
    try {
        const settings = await GlobalSetting.find({}).lean();
        res.json({ success: true, settings });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.put("/settings/:key", async (req, res) => {
    try {
        const setting = await GlobalSetting.findOneAndUpdate(
            { key: req.params.key },
            { $set: { value: req.body.value, description: req.body.description || "", updatedBy: String(req.user._id) } },
            { upsert: true, new: true }
        );
        await logAudit({ req, action: "admin.setting_update", resourceType: "global_setting", resourceId: req.params.key });
        res.json({ success: true, setting });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/queue-health", async (_req, res) => {
    try {
        const [scheduled, pending, processing, published, failed, needsAction, recentFailures] = await Promise.all([
            ScheduledPost.countDocuments({ status: "scheduled" }),
            ScheduledPost.countDocuments({ status: "pending" }),
            ScheduledPost.countDocuments({ status: "processing" }),
            ScheduledPost.countDocuments({ status: "published" }),
            ScheduledPost.countDocuments({ status: "failed" }),
            ScheduledPost.countDocuments({ status: "needs_action" }),
            ScheduledPost.find({ status: { $in: ["failed", "needs_action", "pending"] }, lastError: { $ne: null } })
                .sort({ updatedAt: -1 })
                .limit(20)
                .select("platform status lastError scheduledAt updatedAt retryCount")
                .lean(),
        ]);
        res.json({
            success: true,
            queue: { scheduled, pending, processing, published, failed, needsAction },
            recentFailures,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/workspaces/:id/owner", async (req, res) => {
    try {
        const newOwnerId = String(req.body?.ownerId || "").trim();
        if (!newOwnerId) return res.status(400).json({ success: false, message: "ownerId is required." });
        const owner = await User.findById(newOwnerId).select("_id name email");
        if (!owner) return res.status(404).json({ success: false, message: "Target owner user not found." });
        const workspace = await Workspace.findByIdAndUpdate(
            req.params.id,
            { $set: { ownerId: owner._id } },
            { new: true }
        );
        if (!workspace) return res.status(404).json({ success: false, message: "Workspace not found." });
        await User.findByIdAndUpdate(owner._id, {
            $set: { "workspace.owner": owner._id.toString(), "workspace.name": workspace.name },
        });
        await logAudit({
            req,
            action: "admin.workspace_owner_transfer",
            resourceType: "workspace",
            resourceId: workspace._id,
            metadata: { newOwnerId: owner._id.toString(), email: owner.email },
        });
        res.json({ success: true, workspace });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/platforms", getPlatforms);
router.patch("/platforms/:platform/status", updatePlatformStatus);

export default router;
