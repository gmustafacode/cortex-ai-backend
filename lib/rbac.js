// =====================================================
// Cortex AI — Two-role RBAC definitions (single source of truth)
// Active roles: SUPER_ADMIN (global platform) and ADMIN (workspace-scoped).
// Workspace ADMIN users MUST NEVER access another customer's workspace.
// =====================================================

export const ROLES = Object.freeze({
    SUPER_ADMIN: "SUPER_ADMIN",
    ADMIN: "ADMIN",
});

// Default role for newly registered workspace owners (workspace-scoped only).
export const DEFAULT_ROLE = ROLES.ADMIN;

// Roles that can never be self-assigned via public registration.
export const PROTECTED_ROLES = Object.freeze([ROLES.SUPER_ADMIN, ROLES.ADMIN]);

export const ROLE_DESCRIPTIONS = Object.freeze({
    [ROLES.SUPER_ADMIN]: "Global platform administrator: manages all users, workspaces, subscriptions, platform freeze controls, audit logs, and system health.",
    [ROLES.ADMIN]: "Workspace administrator: strictly scoped to their own authorized workspace, team, businesses, content, social accounts, and analytics.",
});

// Only SUPER_ADMIN has cross-workspace platform-level authority.
export const PLATFORM_ROLES = Object.freeze([ROLES.SUPER_ADMIN]);

// Roles each role may assign within its scope.
export const ASSIGNABLE_ROLES = Object.freeze({
    [ROLES.SUPER_ADMIN]: [ROLES.SUPER_ADMIN, ROLES.ADMIN],
    [ROLES.ADMIN]: [ROLES.ADMIN],
});

export const PERMISSIONS = Object.freeze({
    users: {
        read: "users.read",
        create: "users.create",
        update: "users.update",
        delete: "users.delete",
        manageRoles: "users.manage_roles",
    },
    business: {
        read: "business.read",
        create: "business.create",
        update: "business.update",
        delete: "business.delete",
        manage: "business.manage",
    },
    team: {
        read: "team.read",
        invite: "team.invite",
        update: "team.update",
        remove: "team.remove",
        manageRoles: "team.manage_roles",
    },
    socialAccounts: {
        read: "social_accounts.read",
        connect: "social_accounts.connect",
        disconnect: "social_accounts.disconnect",
        manage: "social_accounts.manage",
    },
    content: {
        read: "content.read",
        create: "content.create",
        update: "content.update",
        delete: "content.delete",
        approve: "content.approve",
        reject: "content.reject",
        schedule: "content.schedule",
        publish: "content.publish",
    },
    analytics: {
        read: "analytics.read",
        export: "analytics.export",
    },
    settings: {
        read: "settings.read",
        update: "settings.update",
    },
    automation: {
        read: "automation.read",
        create: "automation.create",
        update: "automation.update",
        delete: "automation.delete",
    },
    billing: {
        read: "billing.read",
        manage: "billing.manage",
    },
    platform: {
        manage: "platform.manage",
    },
    audit: {
        read: "audit.read",
    },
});

export const ROLE_PERMISSIONS = Object.freeze({
    [ROLES.SUPER_ADMIN]: [
        ...Object.values(PERMISSIONS.users),
        ...Object.values(PERMISSIONS.business),
        ...Object.values(PERMISSIONS.team),
        ...Object.values(PERMISSIONS.socialAccounts),
        ...Object.values(PERMISSIONS.content),
        ...Object.values(PERMISSIONS.analytics),
        ...Object.values(PERMISSIONS.settings),
        ...Object.values(PERMISSIONS.automation),
        ...Object.values(PERMISSIONS.billing),
        PERMISSIONS.platform.manage,
        PERMISSIONS.audit.read,
    ],

    [ROLES.ADMIN]: [
        // Workspace-scoped operations only (enforced by tenant checks in middleware/controllers).
        PERMISSIONS.business.read,
        PERMISSIONS.business.create,
        PERMISSIONS.business.update,
        PERMISSIONS.business.manage,
        PERMISSIONS.team.read,
        PERMISSIONS.team.invite,
        PERMISSIONS.team.update,
        PERMISSIONS.team.remove,
        PERMISSIONS.socialAccounts.read,
        PERMISSIONS.socialAccounts.connect,
        PERMISSIONS.socialAccounts.disconnect,
        ...Object.values(PERMISSIONS.content),
        PERMISSIONS.analytics.read,
        PERMISSIONS.analytics.export,
        ...Object.values(PERMISSIONS.settings),
        PERMISSIONS.automation.read,
        PERMISSIONS.automation.create,
        PERMISSIONS.automation.update,
        PERMISSIONS.automation.delete,
        PERMISSIONS.billing.read,
        PERMISSIONS.billing.manage,
    ],
});

export function isValidRole(role) {
    return typeof role === "string" && Object.values(ROLES).includes(role);
}

export function isPlatformRole(role) {
    return isValidRole(role) && PLATFORM_ROLES.includes(role);
}

export function rolePermissions(role) {
    return isValidRole(role) ? (ROLE_PERMISSIONS[role] || []) : [];
}

export function hasPermission(role, permission) {
    return rolePermissions(role).includes(permission);
}

export function canAssignRole(actorRole, targetRole) {
    if (!isValidRole(actorRole) || !isValidRole(targetRole)) return false;
    return (ASSIGNABLE_ROLES[actorRole] || []).includes(targetRole);
}

// Fail closed: unknown or missing roles receive NO permissions.
export function effectivePermissions(user) {
    if (!user || !isValidRole(user.role)) {
        return { role: null, permissions: [] };
    }
    return { role: user.role, permissions: rolePermissions(user.role) };
}

// Helper to resolve canonical workspace owner id for a user record.
export function resolveWorkspaceOwnerId(user) {
    if (!user) return null;
    if (user.workspace?.owner && user.workspace.owner !== "self") {
        return String(user.workspace.owner);
    }
    return String(user._id);
}
