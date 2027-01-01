import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS } from "../lib/rbac.js";
import { getConnectedAccounts, disconnectAccount } from "../controllers/social.controller.js";
import { getAllPlatformCapabilities, getUniversalPlatformRegistry, SUPPORTED_CORE_PLATFORM_IDS } from "../integrations/registry.js";
import PlatformConfiguration from "../models/platformConfiguration.model.js";
import SocialAccount from "../models/socialAccount.model.js";
import { resolveWorkspaceOwnerId } from "../lib/rbac.js";
import { checkConnectedAccountLimit } from "../services/quota.service.js";
import { decrypt, isEncrypted } from "../utils/encryption.js";
import { setDynamicPlatformCredentials } from "../integrations/extended.adapters.js";

const router = express.Router();

router.get("/capabilities", authMiddleware, async (req, res) => {
    const configs = await PlatformConfiguration.find({}).select("+encryptedCredentials").lean().catch(() => []);
    for (const c of configs) {
        if (c.encryptedCredentials && typeof c.encryptedCredentials === "object") {
            const plain = {};
            for (const [k, v] of Object.entries(c.encryptedCredentials)) {
                if (v) plain[k] = isEncrypted(v) ? decrypt(v) : String(v);
            }
            setDynamicPlatformCredentials(c.platform, plain);
        }
    }
    const statusMap = new Map(configs.map((c) => [c.platform, c]));
    const coreSet = new Set(SUPPORTED_CORE_PLATFORM_IDS);
    const allPlatforms = getAllPlatformCapabilities().map((p) => {
        const cfg = statusMap.get(p.platform);
        const isEnabled = cfg ? cfg.isEnabled !== false : true;
        const operationalStatus = cfg?.status || "ACTIVE";
        return {
            ...p,
            isCoreFive: coreSet.has(p.platform),
            operationalStatus,
            isEnabled,
            allowNewConnections: isEnabled && operationalStatus !== "MAINTENANCE" && (cfg ? cfg.allowNewConnections !== false : true),
            allowPublishing: isEnabled && operationalStatus !== "MAINTENANCE" && (cfg ? cfg.allowPublishing !== false : true),
            allowedPlans: cfg?.allowedPlans || [],
            maintenanceMessage: cfg?.maintenanceMessage || cfg?.pausedReason || null,
        };
    });
    const corePlatforms = allPlatforms.filter((p) => coreSet.has(p.platform));
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const accountQuota = await checkConnectedAccountLimit(ownerId).catch(() => ({ allowed: true, used: 0, limit: 2 }));
    res.json({
        success: true,
        totalPlatforms: allPlatforms.length,
        corePlatforms,
        platforms: allPlatforms,
        universalRegistry: getUniversalPlatformRegistry().length,
        accountQuota,
    });
});

router.get("/accounts", authMiddleware, authorizePermissions(PERMISSIONS.socialAccounts.read), getConnectedAccounts);
router.patch("/accounts/:id", authMiddleware, authorizePermissions(PERMISSIONS.socialAccounts.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const setFields = {};
        if (typeof req.body?.customName === "string") setFields.name = req.body.customName.trim();
        if (Array.isArray(req.body?.postingTimes)) setFields["metadata.postingTimes"] = req.body.postingTimes;
        const account = await SocialAccount.findOneAndUpdate(
            { _id: req.params.id, userId: { $in: [String(req.user._id), ownerId] } },
            { $set: setFields },
            { new: true }
        ).select("-encryptedAccessToken -encryptedRefreshToken -accessToken -refreshToken");
        if (!account) return res.status(404).json({ success: false, message: "Social account not found." });
        res.json({ success: true, account });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});
router.delete("/accounts/:id", authMiddleware, authorizePermissions(PERMISSIONS.socialAccounts.disconnect), disconnectAccount);

export default router;
