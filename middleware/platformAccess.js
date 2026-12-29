import PlatformConfiguration from "../models/platformConfiguration.model.js";

/**
 * isPlatformActive — Helper to check platform status in business logic
 * (services, workers, etc).
 */
export const isPlatformActive = async (platform) => {
    const config = await PlatformConfiguration.findOne({ platform });
    return !config || config.status === "ACTIVE";
};

/**
 * verifyPlatformAccess — middleware to enforce global platform maintenance
 * status before any publishing/scheduling action proceeds.
 */
export const verifyPlatformAccess = (platformParam) => async (req, res, next) => {
    try {
        // Resolve platform from param (string or fn) or request body/params
        const rawPlatform = typeof platformParam === "function" ? platformParam(req) : platformParam;
        const platform = rawPlatform || req.body?.platform || req.params?.platform;
        if (!platform) return next(); // Fall through if can't resolve

        const normalized = String(platform).toLowerCase();

        // Check per-user platform restriction if set by Super Admin
        if (req.user && req.user.role !== "SUPER_ADMIN") {
            if (Array.isArray(req.user.disabledPlatforms) && req.user.disabledPlatforms.includes(normalized)) {
                return res.status(403).json({
                    success: false,
                    code: "PLATFORM_DISABLED_FOR_USER",
                    message: `Access to ${normalized} has been disabled for your account by administrator.`,
                });
            }
            if (Array.isArray(req.user.allowedPlatforms) && req.user.allowedPlatforms.length > 0 && !req.user.allowedPlatforms.includes(normalized)) {
                return res.status(403).json({
                    success: false,
                    code: "PLATFORM_NOT_ALLOWED",
                    message: `Your account does not have access to ${normalized}.`,
                });
            }
        }

        const config = await PlatformConfiguration.findOne({ platform: normalized });
        const isMaintenance = config && config.status === "MAINTENANCE";

        if (!config || !isMaintenance) {
            return next();
        }

        // SUPER_ADMIN can always bypass platform maintenance
        if (req.user?.role === "SUPER_ADMIN") {
            return next();
        }

        return res.status(503).json({
            success: false,
            code: "PLATFORM_MAINTENANCE",
            message: `${platform} is temporarily under maintenance. ${config.maintenanceMessage || ""}`.trim(),
        });
    } catch (error) {
        res.status(500).json({ message: "Platform check failed", error: error.message });
    }
};
