import PlatformConfiguration from "../models/platformConfiguration.model.js";
import Subscription from "../models/subscription.model.js";
import User from "../models/user.model.js";
import { checkConnectedAccountLimit } from "../services/quota.service.js";
import { resolveWorkspaceOwnerId } from "../lib/rbac.js";

/**
 * Resolves effective runtime policy for a social platform from PlatformConfiguration.
 */
export const getPlatformPolicy = async (platform) => {
    const normalized = String(platform || "").toLowerCase().trim();
    const config = await PlatformConfiguration.findOne({ platform: normalized }).lean();

    const isEnabled = config ? config.isEnabled !== false : true;
    const isMaintenance = config?.status === "MAINTENANCE";
    const allowNewConnections = isEnabled && !isMaintenance && (config ? config.allowNewConnections !== false : true);
    const allowPublishing = isEnabled && !isMaintenance && (config ? config.allowPublishing !== false : true);
    const allowedPlans = Array.isArray(config?.allowedPlans) ? config.allowedPlans.filter(Boolean) : [];
    const scheduledPolicy = config?.scheduledPolicy === "block" ? "block" : "pause";
    const reason =
        config?.maintenanceMessage ||
        config?.pausedReason ||
        (!isEnabled
            ? `${normalized} is currently deactivated by the platform administrator.`
            : isMaintenance
                ? `${normalized} is temporarily under maintenance.`
                : `${normalized} action is currently disabled by the platform administrator.`);

    return {
        platform: normalized,
        config,
        isEnabled,
        isMaintenance,
        allowNewConnections,
        allowPublishing,
        allowedPlans,
        scheduledPolicy,
        reason,
    };
};

/**
 * Lightweight boolean check used by publishing engine & scheduler.
 */
export const isPlatformActive = async (platform) => {
    const policy = await getPlatformPolicy(platform);
    return policy.allowPublishing;
};

const checkUserPlatformOverrides = (user, normalized) => {
    if (!user) return null;
    if (Array.isArray(user.disabledPlatforms) && user.disabledPlatforms.includes(normalized)) {
        return {
            allowed: false,
            code: "USER_PLATFORM_DISABLED",
            status: 403,
            message: `${normalized} access has been disabled on your account by administrator.`,
        };
    }
    if (Array.isArray(user.allowedPlatforms) && user.allowedPlatforms.length > 0 && !user.allowedPlatforms.includes(normalized)) {
        return {
            allowed: false,
            code: "USER_PLATFORM_NOT_PERMITTED",
            status: 403,
            message: `Your account is restricted from using ${normalized}.`,
        };
    }
    return null;
};

const checkPlanGating = async (policy, user, workspaceOwnerId) => {
    if (!policy.allowedPlans.length) return null;
    if (user?.role === "SUPER_ADMIN") return null;
    const ownerId = String(workspaceOwnerId || user?._id || "");
    if (!ownerId) return null;
    const sub = await Subscription.findOne({ workspaceOwnerId: ownerId, status: { $in: ["active", "trialing"] } }).lean();
    const plan = String(sub?.plan || "free").toLowerCase();
    if (!policy.allowedPlans.map((p) => p.toLowerCase()).includes(plan)) {
        return {
            allowed: false,
            code: "PLATFORM_PLAN_RESTRICTED",
            status: 403,
            message: `${policy.platform} is restricted to these subscription plans: ${policy.allowedPlans.join(", ")}. Current plan: ${plan}.`,
        };
    }
    return null;
};

export const checkPlatformConnectionAccess = async ({ platform, user = null, workspaceOwnerId = null }) => {
    const policy = await getPlatformPolicy(platform);
    const userOverride = checkUserPlatformOverrides(user, policy.platform);
    if (userOverride) return { ...userOverride, policy };

    if (user?.role !== "SUPER_ADMIN") {
        if (!policy.isEnabled) {
            return {
                allowed: false,
                code: "PLATFORM_DISABLED",
                status: 503,
                message: policy.reason,
                policy,
            };
        }
        if (policy.isMaintenance) {
            return {
                allowed: false,
                code: "PLATFORM_MAINTENANCE",
                status: 503,
                message: policy.reason,
                policy,
            };
        }
        if (!policy.allowNewConnections) {
            return {
                allowed: false,
                code: "PLATFORM_CONNECTIONS_DISABLED",
                status: 403,
                message: policy.reason || `New ${policy.platform} connections are temporarily disabled by the administrator. Existing connected accounts remain preserved.`,
                policy,
            };
        }
        const planCheck = await checkPlanGating(policy, user, workspaceOwnerId);
        if (planCheck) return { ...planCheck, policy };
    }

    return { allowed: true, policy };
};

export const checkPlatformPublishAccess = async ({ platform, user = null, workspaceOwnerId = null, bypassSuperAdmin = false }) => {
    const policy = await getPlatformPolicy(platform);
    const userOverride = checkUserPlatformOverrides(user, policy.platform);
    if (userOverride) return { ...userOverride, policy };

    const isSuperAdmin = bypassSuperAdmin && user?.role === "SUPER_ADMIN";
    if (!isSuperAdmin) {
        if (!policy.isEnabled) {
            return {
                allowed: false,
                code: "PLATFORM_DISABLED",
                status: 503,
                message: policy.reason,
                policy,
            };
        }
        if (policy.isMaintenance) {
            return {
                allowed: false,
                code: "PLATFORM_MAINTENANCE",
                status: 503,
                message: policy.reason,
                policy,
            };
        }
        if (!policy.allowPublishing) {
            return {
                allowed: false,
                code: "PLATFORM_PUBLISHING_DISABLED",
                status: 503,
                message: policy.reason || `Publishing to ${policy.platform} is temporarily paused by the administrator.`,
                policy,
            };
        }
        const planCheck = await checkPlanGating(policy, user, workspaceOwnerId);
        if (planCheck) return { ...planCheck, policy };
    }

    return { allowed: true, policy };
};

/**
 * Helper for OAuth `/connect` endpoints where user may authenticate via Bearer header OR `?token=`.
 * Returns `{ allowed: true }` or writes a JSON 403/503 response and returns `{ allowed: false }`.
 */
export const assertConnectAllowed = async ({ req, res, platform, userId }) => {
    let user = req.user || null;
    if (!user && userId) {
        user = await User.findById(userId)
            .select("role status blocked disabledPlatforms allowedPlatforms workspaceOwnerId")
            .lean()
            .catch(() => null);
    }
    const workspaceOwnerId = user ? resolveWorkspaceOwnerId(user) : (userId ? String(userId) : null);
    const check = await checkPlatformConnectionAccess({ platform, user, workspaceOwnerId });
    if (!check.allowed) {
        res.status(check.status || 403).json({
            success: false,
            code: check.code,
            platform: String(platform).toLowerCase(),
            message: check.message,
        });
        return false;
    }

    if (workspaceOwnerId && user?.role !== "SUPER_ADMIN" && req?.query?.reconnect !== "1") {
        const slotCheck = await checkConnectedAccountLimit(workspaceOwnerId, { userId, platform }).catch(() => ({ allowed: true }));
        if (!slotCheck.allowed) {
            res.status(403).json({
                success: false,
                code: slotCheck.code,
                platform: String(platform).toLowerCase(),
                used: slotCheck.used,
                limit: slotCheck.limit,
                message: slotCheck.message,
            });
            return false;
        }
    }

    return true;
};

/**
 * verifyPlatformAccess — middleware to enforce global platform activation/maintenance
 * & per-user platform permissions on publishing routes.
 */
export const verifyPlatformAccess = (platformParam) => async (req, res, next) => {
    try {
        const platform = typeof platformParam === "function" ? platformParam(req) : platformParam;
        if (!platform) return next();

        const workspaceOwnerId = req.user?.workspaceOwnerId ? String(req.user.workspaceOwnerId) : req.user?._id ? String(req.user._id) : null;
        const check = await checkPlatformPublishAccess({
            platform,
            user: req.user,
            workspaceOwnerId,
            bypassSuperAdmin: true,
        });

        if (!check.allowed) {
            return res.status(check.status || 503).json({
                success: false,
                code: check.code,
                message: check.message,
            });
        }

        return next();
    } catch (error) {
        console.error("[verifyPlatformAccess] Error:", error.message);
        return next();
    }
};
