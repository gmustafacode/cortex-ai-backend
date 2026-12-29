import PlatformConfiguration from "../models/platformConfiguration.model.js";
import { logAudit } from "../services/audit.service.js";

// All 7 required Cortex AI platforms
export const SUPPORTED_PLATFORMS = [
    { key: "facebook", label: "Facebook", icon: "logo-facebook" },
    { key: "instagram", label: "Instagram", icon: "logo-instagram" },
    { key: "linkedin", label: "LinkedIn", icon: "logo-linkedin" },
    { key: "x", label: "X / Twitter", icon: "logo-x" },
    { key: "tiktok", label: "TikTok", icon: "logo-tiktok" },
    { key: "youtube", label: "YouTube", icon: "logo-youtube" },
    { key: "threads", label: "Threads", icon: "logo-threads" },
];

export const ensurePlatformConfigs = async () => {
    for (const p of SUPPORTED_PLATFORMS) {
        await PlatformConfiguration.findOneAndUpdate(
            { platform: p.key },
            { $setOnInsert: { platform: p.key, status: "ACTIVE", maintenanceMessage: null } },
            { upsert: true, new: true }
        );
    }
};

export const getPlatforms = async (_req, res) => {
    try {
        const configs = await PlatformConfiguration.find({}).lean();
        const map = new Map(configs.map((c) => [c.platform, c]));
        const platforms = SUPPORTED_PLATFORMS.map((p) => {
            const c = map.get(p.key) || { status: "ACTIVE", maintenanceMessage: null, updatedAt: null, updatedBy: null };
            return {
                key: p.key,
                label: p.label,
                icon: p.icon,
                status: c.status,
                maintenanceMessage: c.maintenanceMessage || null,
                updatedAt: c.updatedAt,
                updatedBy: c.updatedBy,
            };
        });
        res.status(200).json({ success: true, platforms });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

export const getPlatform = async (req, res) => {
    try {
        const platform = String(req.params.platform || "").toLowerCase();
        const config = await PlatformConfiguration.findOne({ platform }).lean();
        if (!config) return res.status(404).json({ success: false, message: "Platform not found" });
        res.status(200).json({ success: true, platform: config });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

export const updatePlatformStatus = async (req, res) => {
    try {
        const platform = String(req.params.platform || "").toLowerCase();
        if (!SUPPORTED_PLATFORMS.some((p) => p.key === platform)) {
            return res.status(404).json({ success: false, message: `Unsupported platform: ${platform}` });
        }
        const { status, maintenanceMessage } = req.body;
        if (!status || !["ACTIVE", "MAINTENANCE"].includes(status)) {
            return res.status(400).json({ success: false, message: "status must be ACTIVE or MAINTENANCE" });
        }

        const config = await PlatformConfiguration.findOneAndUpdate(
            { platform },
            {
                $set: {
                    status,
                    maintenanceMessage: status === "MAINTENANCE" ? (maintenanceMessage || "Temporarily frozen by administrator") : null,
                    updatedBy: req.user?._id?.toString() || null,
                    updatedAt: new Date(),
                },
            },
            { upsert: true, new: true }
        );

        await logAudit({
            req,
            action: status === "MAINTENANCE" ? "platform.freeze" : "platform.unfreeze",
            resourceType: "platform",
            resourceId: platform,
            metadata: { status, maintenanceMessage: config.maintenanceMessage },
        });

        res.status(200).json({ success: true, platform: config });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};
