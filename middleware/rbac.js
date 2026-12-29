import {
    ROLES,
    PLATFORM_ROLES,
    canAssignRole,
    isValidRole,
    isPlatformRole,
    effectivePermissions,
    resolveWorkspaceOwnerId,
} from "../lib/rbac.js";

// Restricts a route to an explicit list of valid roles. Fails closed on unknown roles.
export const authorizeRoles = (...roles) => (req, res, next) => {
    if (!req.user) {
        if (req.userId) return res.status(503).json({ message: "Service temporarily unavailable", code: "DB_UNAVAILABLE", retryable: true });
        return res.status(401).json({ message: "Unauthenticated" });
    }
    if (!isValidRole(req.user.role) || !roles.includes(req.user.role)) {
        return res.status(403).json({ message: "You do not have access to this resource.", code: "FORBIDDEN_ROLE" });
    }
    next();
};

// Requires at least one of the listed permissions (any-of). Fails closed on invalid roles.
export const authorizePermissions = (...permissions) => (req, res, next) => {
    if (!req.user) {
        if (req.userId) return res.status(503).json({ message: "Service temporarily unavailable", code: "DB_UNAVAILABLE", retryable: true });
        return res.status(401).json({ message: "Unauthenticated" });
    }
    const { permissions: effectivePerms } = effectivePermissions(req.user);
    if (effectivePerms.some((p) => permissions.includes(p))) return next();
    return res.status(403).json({
        message: "You are not authorized to perform this action.",
        code: "FORBIDDEN_PERMISSION",
        required: permissions,
    });
};

export const authorizePermission = (permission) => authorizePermissions(permission);

// Strict tenant isolation: only SUPER_ADMIN may access another workspace.
// Workspace ADMIN users are strictly restricted to their own workspace.
export const verifyWorkspaceAccess = ({ field = "ownerId" } = {}) => (req, res, next) => {
    if (!req.user) return res.status(401).json({ message: "Unauthenticated" });

    const myWorkspaceOwner = resolveWorkspaceOwnerId(req.user);
    const targetOwner = String(req.params?.[field] ?? req.body?.[field] ?? req.query?.[field] ?? myWorkspaceOwner);

    if (targetOwner === myWorkspaceOwner || isPlatformRole(req.user.role)) {
        return next();
    }

    return res.status(404).json({ message: "Resource not found.", code: "WORKSPACE_NOT_FOUND" });
};

// Confirms resource belongs to requester's workspace (or requester is SUPER_ADMIN).
export const verifyResourceOwnership = ({ model, idParam = "id", ownerField = "userId" }) =>
    async (req, res, next) => {
        try {
            if (!req.user) return res.status(401).json({ message: "Unauthenticated" });
            const resourceId = req.params[idParam];
            if (!resourceId) return res.status(400).json({ message: `Missing resource id "${idParam}"` });

            const resource = await model.findById(resourceId).lean();
            if (!resource) return res.status(404).json({ message: "Resource not found.", code: "RESOURCE_NOT_FOUND" });

            const resourceOwnerId = String(resource[ownerField] ?? "");
            const myUserId = String(req.user._id);
            const myWorkspaceOwner = resolveWorkspaceOwnerId(req.user);

            if (resourceOwnerId === myUserId || resourceOwnerId === myWorkspaceOwner || isPlatformRole(req.user.role)) {
                req.resource = resource;
                return next();
            }

            return res.status(404).json({ message: "Resource not found.", code: "WORKSPACE_NOT_FOUND" });
        } catch (error) {
            next(error);
        }
    };

export function validateRoleAssignment(req, targetRole) {
    const actor = req.user;
    if (!actor || !isValidRole(actor.role)) {
        return { ok: false, status: 403, message: "Unauthorized actor role.", code: "FORBIDDEN_ROLE_ASSIGNMENT" };
    }
    if (!isValidRole(targetRole)) {
        return { ok: false, status: 400, message: "Invalid role", code: "INVALID_ROLE" };
    }
    if (!canAssignRole(actor.role, targetRole)) {
        return {
            ok: false,
            status: 403,
            message: "You are not allowed to assign this role.",
            code: "FORBIDDEN_ROLE_ASSIGNMENT",
        };
    }
    return { ok: true, role: targetRole };
}

export { ROLES, PLATFORM_ROLES, effectivePermissions };
