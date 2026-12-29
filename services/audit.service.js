import AuditLog from "../models/auditLog.model.js";
import { resolveWorkspaceOwnerId } from "../lib/rbac.js";

export async function logAudit({ req = null, actor = null, action, resourceType = null, resourceId = null, outcome = "success", workspaceOwnerId = null, metadata = {} }) {
    try {
        const user = actor || req?.user || null;
        await AuditLog.create({
            actorId: user?._id ? String(user._id) : (req?.userId || null),
            actorRole: user?.role || null,
            actorEmail: user?.email || null,
            workspaceOwnerId: workspaceOwnerId || (user ? resolveWorkspaceOwnerId(user) : null),
            action,
            resourceType,
            resourceId: resourceId ? String(resourceId) : null,
            outcome,
            ipAddress: req?.ip || req?.socket?.remoteAddress || null,
            userAgent: req?.headers?.["user-agent"] || null,
            metadata,
        });
    } catch (error) {
        console.warn("[Audit] Failed to write audit log:", error.message);
    }
}
