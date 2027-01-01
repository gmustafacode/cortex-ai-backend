import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizeRoles } from "../middleware/rbac.js";
import { ROLES } from "../lib/rbac.js";
import PlatformConfiguration from "../models/platformConfiguration.model.js";
import AdvertisingConnection, { AD_PROVIDERS } from "../models/advertisingConnection.model.js";
import AdvertisingAccount from "../models/advertisingAccount.model.js";
import AdvertisingCampaign from "../models/advertisingCampaign.model.js";
import AdvertisingAuditLog from "../models/advertisingAuditLog.model.js";
import { getAdProvider, getAllAdProvidersSummary } from "../ads/providers/adProvider.registry.js";
import { setDynamicAdProviderCredentials } from "../ads/providers/baseAdProvider.js";
import { encrypt, decrypt, isEncrypted } from "../utils/encryption.js";
import { logAudit } from "../services/audit.service.js";

const router = express.Router();
router.use(authMiddleware, authorizeRoles(ROLES.SUPER_ADMIN));

function maskSecretHint(val) {
    const s = String(val || "").trim();
    if (!s) return null;
    if (s.length <= 6) return "***";
    return `${s.slice(0, 3)}***${s.slice(-3)}`;
}

export async function hydrateAdProviderCredentialsFromDB() {
    try {
        const docs = await PlatformConfiguration.find({ platform: { $in: AD_PROVIDERS } }).lean();
        for (const doc of docs) {
            if (!doc?.encryptedCredentials) continue;
            const plain = {};
            for (const [k, enc] of Object.entries(doc.encryptedCredentials)) {
                if (!enc) continue;
                try {
                    plain[k] = isEncrypted(enc) ? decrypt(enc) : String(enc);
                } catch {
                    // Skip unreadable entry cleanly
                }
            }
            if (Object.keys(plain).length > 0) {
                setDynamicAdProviderCredentials(doc.platform, plain);
            }
        }
    } catch {
        // Non-fatal during boot if DB not ready yet
    }
}

router.get("/overview", async (_req, res) => {
    try {
        await hydrateAdProviderCredentialsFromDB();
        const [
            totalConnections,
            activeConnections,
            totalAccounts,
            totalCampaigns,
            activeCampaigns,
            pausedCampaigns,
            recentAuditLogs,
            configs,
        ] = await Promise.all([
            AdvertisingConnection.countDocuments({}),
            AdvertisingConnection.countDocuments({ status: "active" }),
            AdvertisingAccount.countDocuments({ status: { $ne: "disconnected" } }),
            AdvertisingCampaign.countDocuments({}),
            AdvertisingCampaign.countDocuments({ status: "active" }),
            AdvertisingCampaign.countDocuments({ status: "paused" }),
            AdvertisingAuditLog.find({}).sort({ createdAt: -1 }).limit(50).lean(),
            PlatformConfiguration.find({ platform: { $in: AD_PROVIDERS } }).select("-encryptedCredentials").lean(),
        ]);

        const cfgMap = new Map(configs.map((c) => [c.platform, c]));
        const providers = getAllAdProvidersSummary().map((p) => {
            const cfg = cfgMap.get(p.key);
            return {
                ...p,
                isEnabled: cfg ? cfg.isEnabled !== false : true,
                status: cfg?.status || "ACTIVE",
                maintenanceMessage: cfg?.maintenanceMessage || null,
                credentialHints: cfg?.credentialHints || {},
                lastTestedAt: cfg?.lastTestedAt || null,
                lastTestResult: cfg?.lastTestResult || null,
            };
        });

        res.json({
            success: true,
            summary: {
                totalConnections,
                activeConnections,
                totalAccounts,
                totalCampaigns,
                activeCampaigns,
                pausedCampaigns,
                configuredProvidersCount: providers.filter((p) => p.configured).length,
            },
            providers,
            recentAuditLogs,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.put("/providers/:provider/credentials", async (req, res) => {
    try {
        const providerKey = String(req.params.provider || "").toLowerCase().trim();
        const provider = getAdProvider(providerKey);
        if (!provider) return res.status(404).json({ success: false, message: `Unknown Ad Provider "${providerKey}".` });

        const incoming = req.body?.credentials || {};
        const existing = await PlatformConfiguration.findOne({ platform: providerKey });
        const encMap = { ...(existing?.encryptedCredentials || {}) };
        const hintMap = { ...(existing?.credentialHints || {}) };
        const plainRuntime = {};

        for (const [k, raw] of Object.entries(incoming)) {
            const key = String(k || "").trim();
            const val = String(raw || "").trim();
            if (!key || !val) continue;
            encMap[key] = encrypt(val);
            hintMap[key] = maskSecretHint(val);
            plainRuntime[key] = val;
        }

        // Preserve already stored keys in runtime hydration
        for (const [k, enc] of Object.entries(encMap)) {
            if (!plainRuntime[k] && enc) {
                try {
                    plainRuntime[k] = isEncrypted(enc) ? decrypt(enc) : String(enc);
                } catch {
                    // ignore
                }
            }
        }
        setDynamicAdProviderCredentials(providerKey, plainRuntime);

        await PlatformConfiguration.findOneAndUpdate(
            { platform: providerKey },
            {
                $set: {
                    platform: providerKey,
                    encryptedCredentials: encMap,
                    credentialHints: hintMap,
                    updatedBy: req.user._id,
                },
            },
            { upsert: true, new: true }
        );

        await logAudit({
            req,
            action: "super_admin.ads.credentials_updated",
            resourceType: "ad_provider",
            resourceId: providerKey,
            metadata: { keysUpdated: Object.keys(incoming).filter((k) => Boolean(incoming[k])) },
        });

        res.json({
            success: true,
            provider: providerKey,
            configured: provider.isConfigured(),
            credentialHints: hintMap,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/providers/:provider/test", async (req, res) => {
    try {
        await hydrateAdProviderCredentialsFromDB();
        const providerKey = String(req.params.provider || "").toLowerCase().trim();
        const provider = getAdProvider(providerKey);
        if (!provider) return res.status(404).json({ success: false, message: `Unknown Ad Provider "${providerKey}".` });

        const configured = Boolean(provider.isConfigured());
        let oauthUrlTested = false;
        let message = configured ? "Credentials configured; OAuth authorization URL built cleanly." : `Missing credentials (${provider.envVars.join(", ")}).`;

        if (configured && typeof provider.getAuthUrl === "function") {
            try {
                const sampleUrl = provider.getAuthUrl({ state: "diag_test", codeChallenge: "diag_pkce" });
                oauthUrlTested = Boolean(sampleUrl && sampleUrl.startsWith("https://"));
            } catch (e) {
                message = e.message;
            }
        }

        const connectedAccounts = await AdvertisingAccount.countDocuments({ provider: providerKey, status: { $ne: "disconnected" } });
        const diagnostic = {
            provider: providerKey,
            label: provider.label,
            apiVersion: provider.apiVersion,
            configured,
            oauthUrlTested,
            connectedAccounts,
            message,
            testedAt: new Date().toISOString(),
        };

        await PlatformConfiguration.findOneAndUpdate(
            { platform: providerKey },
            { $set: { lastTestedAt: new Date(), lastTestResult: diagnostic } },
            { upsert: true }
        );

        res.json({ success: true, diagnostic });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/providers/:provider/freeze", async (req, res) => {
    try {
        const providerKey = String(req.params.provider || "").toLowerCase().trim();
        const provider = getAdProvider(providerKey);
        if (!provider) return res.status(404).json({ success: false, message: `Unknown Ad Provider "${providerKey}".` });

        const frozen = Boolean(req.body?.frozen);
        const reason = String(req.body?.reason || (frozen ? "Paused by Super Admin Ads Governance" : "Resumed by Super Admin")).trim();
        const cfg = await PlatformConfiguration.findOneAndUpdate(
            { platform: providerKey },
            {
                $set: {
                    platform: providerKey,
                    status: frozen ? "MAINTENANCE" : "ACTIVE",
                    isEnabled: !frozen,
                    allowNewConnections: !frozen,
                    allowPublishing: !frozen,
                    maintenanceMessage: frozen ? reason : "",
                    pausedReason: frozen ? reason : "",
                    updatedBy: req.user._id,
                },
            },
            { upsert: true, new: true }
        ).select("-encryptedCredentials");

        await AdvertisingAuditLog.create({
            workspaceOwnerId: "GLOBAL_PLATFORM",
            actorUserId: String(req.user._id),
            actorEmail: req.user.email,
            action: frozen ? "super_admin.ads.provider_frozen" : "super_admin.ads.provider_resumed",
            entityType: "account",
            entityId: providerKey,
            provider: providerKey,
            details: { reason },
        });

        res.json({ success: true, config: cfg });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/audit-logs", async (_req, res) => {
    try {
        const logs = await AdvertisingAuditLog.find({}).sort({ createdAt: -1 }).limit(150).lean();
        res.json({ success: true, logs });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
