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
    media: {
        upload: "media.upload",
        delete: "media.delete",
    },
    ai: {
        generate: "ai.generate",
    },
    webhooks: {
        read: "webhooks.read",
        manage: "webhooks.manage",
    },
    roles: {
        read: "roles.read",
        manage: "roles.manage",
    },
    api: {
        access: "api.access",
    },
    ads: {
        read: "ads.read",
        connect: "ads.connect",
        disconnect: "ads.disconnect",
        manage: "ads.manage",
        publish: "ads.publish",
        spendApprove: "ads.spend_approve",
        analytics: "ads.analytics",
    },
});

export const WORKSPACE_ROLES = Object.freeze({
    ORG_OWNER: "ORG_OWNER",
    ORG_ADMIN: "ORG_ADMIN",
    AGENCY_ADMIN: "AGENCY_ADMIN",
    AD_MANAGER: "AD_MANAGER",
    CREATIVE_DIRECTOR: "CREATIVE_DIRECTOR",
    CLIENT_APPROVER: "CLIENT_APPROVER",
    MANAGER: "MANAGER",
    TEAM_LEAD: "TEAM_LEAD",
    EDITOR: "EDITOR",
    CONTRIBUTOR: "CONTRIBUTOR",
    APPROVER: "APPROVER",
    ANALYST: "ANALYST",
    VIEWER: "VIEWER",
});

export const WORKSPACE_ROLE_PERMISSIONS = Object.freeze({
    [WORKSPACE_ROLES.ORG_OWNER]: [
        ...Object.values(PERMISSIONS.business),
        ...Object.values(PERMISSIONS.team),
        ...Object.values(PERMISSIONS.socialAccounts),
        ...Object.values(PERMISSIONS.content),
        ...Object.values(PERMISSIONS.analytics),
        ...Object.values(PERMISSIONS.settings),
        ...Object.values(PERMISSIONS.automation),
        ...Object.values(PERMISSIONS.billing),
        ...Object.values(PERMISSIONS.media),
        ...Object.values(PERMISSIONS.ai),
        ...Object.values(PERMISSIONS.webhooks),
        ...Object.values(PERMISSIONS.roles),
        ...Object.values(PERMISSIONS.ads),
        PERMISSIONS.api.access,
    ],
    [WORKSPACE_ROLES.ORG_ADMIN]: [
        PERMISSIONS.business.read, PERMISSIONS.business.update, PERMISSIONS.business.manage,
        ...Object.values(PERMISSIONS.team),
        PERMISSIONS.socialAccounts.read, PERMISSIONS.socialAccounts.connect, PERMISSIONS.socialAccounts.disconnect,
        ...Object.values(PERMISSIONS.ads),
        ...Object.values(PERMISSIONS.content),
        ...Object.values(PERMISSIONS.analytics),
        ...Object.values(PERMISSIONS.settings),
        ...Object.values(PERMISSIONS.automation),
        PERMISSIONS.billing.read,
        ...Object.values(PERMISSIONS.media),
        ...Object.values(PERMISSIONS.ai),
        ...Object.values(PERMISSIONS.webhooks),
    ],
    [WORKSPACE_ROLES.AGENCY_ADMIN]: [
        PERMISSIONS.business.read, PERMISSIONS.business.update,
        ...Object.values(PERMISSIONS.team),
        PERMISSIONS.socialAccounts.read, PERMISSIONS.socialAccounts.connect, PERMISSIONS.socialAccounts.disconnect,
        ...Object.values(PERMISSIONS.ads),
        ...Object.values(PERMISSIONS.content),
        ...Object.values(PERMISSIONS.analytics),
        ...Object.values(PERMISSIONS.media),
        ...Object.values(PERMISSIONS.ai),
    ],
    [WORKSPACE_ROLES.AD_MANAGER]: [
        PERMISSIONS.business.read, PERMISSIONS.socialAccounts.read,
        PERMISSIONS.ads.read, PERMISSIONS.ads.connect, PERMISSIONS.ads.manage, PERMISSIONS.ads.publish, PERMISSIONS.ads.analytics,
        PERMISSIONS.media.upload, PERMISSIONS.ai.generate,
    ],
    [WORKSPACE_ROLES.CREATIVE_DIRECTOR]: [
        PERMISSIONS.business.read, PERMISSIONS.ads.read, PERMISSIONS.ads.manage,
        ...Object.values(PERMISSIONS.content), ...Object.values(PERMISSIONS.media), PERMISSIONS.ai.generate,
    ],
    [WORKSPACE_ROLES.CLIENT_APPROVER]: [
        PERMISSIONS.business.read,
        PERMISSIONS.ads.read, PERMISSIONS.ads.spendApprove, PERMISSIONS.ads.analytics,
        PERMISSIONS.content.read, PERMISSIONS.content.approve, PERMISSIONS.content.reject,
        PERMISSIONS.analytics.read,
    ],
    [WORKSPACE_ROLES.MANAGER]: [
        PERMISSIONS.business.read, PERMISSIONS.team.read,
        PERMISSIONS.socialAccounts.read, PERMISSIONS.socialAccounts.connect,
        PERMISSIONS.ads.read, PERMISSIONS.ads.connect, PERMISSIONS.ads.manage, PERMISSIONS.ads.analytics,
        ...Object.values(PERMISSIONS.content),
        ...Object.values(PERMISSIONS.analytics),
        ...Object.values(PERMISSIONS.automation),
        ...Object.values(PERMISSIONS.media),
        ...Object.values(PERMISSIONS.ai),
    ],
    [WORKSPACE_ROLES.TEAM_LEAD]: [
        PERMISSIONS.business.read, PERMISSIONS.team.read, PERMISSIONS.socialAccounts.read,
        ...Object.values(PERMISSIONS.content),
        PERMISSIONS.analytics.read, ...Object.values(PERMISSIONS.media), PERMISSIONS.ai.generate,
    ],
    [WORKSPACE_ROLES.EDITOR]: [
        PERMISSIONS.business.read, PERMISSIONS.socialAccounts.read,
        PERMISSIONS.content.read, PERMISSIONS.content.create, PERMISSIONS.content.update,
        PERMISSIONS.content.schedule, PERMISSIONS.media.upload, PERMISSIONS.ai.generate,
    ],
    [WORKSPACE_ROLES.CONTRIBUTOR]: [
        PERMISSIONS.business.read, PERMISSIONS.socialAccounts.read,
        PERMISSIONS.content.read, PERMISSIONS.content.create, PERMISSIONS.content.update,
        PERMISSIONS.media.upload, PERMISSIONS.ai.generate,
    ],
    [WORKSPACE_ROLES.APPROVER]: [
        PERMISSIONS.business.read, PERMISSIONS.socialAccounts.read,
        PERMISSIONS.content.read, PERMISSIONS.content.approve, PERMISSIONS.content.reject,
        PERMISSIONS.analytics.read,
    ],
    [WORKSPACE_ROLES.ANALYST]: [
        PERMISSIONS.business.read, PERMISSIONS.socialAccounts.read, PERMISSIONS.content.read,
        PERMISSIONS.analytics.read, PERMISSIONS.analytics.export,
        PERMISSIONS.ads.read, PERMISSIONS.ads.analytics,
    ],
    [WORKSPACE_ROLES.VIEWER]: [
        PERMISSIONS.business.read, PERMISSIONS.socialAccounts.read, PERMISSIONS.content.read, PERMISSIONS.analytics.read,
        PERMISSIONS.ads.read,
    ],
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
        ...Object.values(PERMISSIONS.media),
        ...Object.values(PERMISSIONS.ai),
        ...Object.values(PERMISSIONS.webhooks),
        ...Object.values(PERMISSIONS.roles),
        ...Object.values(PERMISSIONS.ads),
        PERMISSIONS.api.access,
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
        ...Object.values(PERMISSIONS.ads),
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
        ...Object.values(PERMISSIONS.media),
        ...Object.values(PERMISSIONS.ai),
        ...Object.values(PERMISSIONS.webhooks),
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
