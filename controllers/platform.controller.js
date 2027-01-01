import PlatformConfiguration from "../models/platformConfiguration.model.js";
import SocialAccount from "../models/socialAccount.model.js";
import ScheduledPost from "../models/scheduledPost.model.js";
import PublishingLog from "../models/publishingLog.model.js";
import { getAllPlatformCapabilities, getAdapter } from "../integrations/registry.js";
import { setDynamicPlatformCredentials } from "../integrations/extended.adapters.js";
import { maskApiKey } from "../config/aiCatalog.config.js";
import { encrypt, decrypt, isEncrypted } from "../utils/encryption.js";
import { logAudit } from "../services/audit.service.js";

export const SUPPORTED_PLATFORMS = getAllPlatformCapabilities().map((p) => ({
    key: p.platform,
    label: p.label,
    category: p.category,
    authType: p.authType,
    configured: p.configured,
    statusCategory: p.statusCategory,
    apiVersion: p.apiVersion,
    scopes: p.scopes,
    envVars: p.envVars,
    credentialFields: p.credentialFields,
    portalUrl: p.portalUrl,
    approvalNote: p.approvalNote,
    capabilities: p.capabilities,
}));

export const ensurePlatformConfigs = async () => {
    for (const p of SUPPORTED_PLATFORMS) {
        await PlatformConfiguration.findOneAndUpdate(
            { platform: p.key },
            {
                $setOnInsert: {
                    platform: p.key,
                    status: "ACTIVE",
                    isEnabled: true,
                    allowNewConnections: true,
                    allowPublishing: true,
                    allowedPlans: [],
                    scheduledPolicy: "pause",
                },
            },
            { upsert: true, new: true }
        );
    }
};

export const getPlatforms = async (_req, res) => {
    try {
        await ensurePlatformConfigs();
        const [configs, accountAgg, postAgg, recentErrors] = await Promise.all([
            PlatformConfiguration.find({}).select("+encryptedCredentials").lean(),
            SocialAccount.aggregate([
                {
                    $group: {
                        _id: { $toLower: "$platform" },
                        connected: { $sum: { $cond: [{ $eq: ["$isConnected", true] }, 1, 0] } },
                        errored: {
                            $sum: {
                                $cond: [
                                    { $and: [{ $eq: ["$isConnected", true] }, { $ne: ["$status", "active"] }] },
                                    1,
                                    0,
                                ],
                            },
                        },
                    },
                },
            ]).catch(() => []),
            ScheduledPost.aggregate([
                {
                    $group: {
                        _id: { platform: { $toLower: "$platform" }, status: "$status" },
                        count: { $sum: 1 },
                    },
                },
            ]).catch(() => []),
            PublishingLog.find({ status: { $in: ["failed", "skipped_frozen"] } })
                .sort({ createdAt: -1 })
                .limit(50)
                .select("platform status errorCode errorMessage createdAt")
                .lean()
                .catch(() => []),
        ]);

        const configMap = new Map(configs.map((c) => [c.platform, c]));
        const accountMap = new Map(accountAgg.map((a) => [a._id, a]));
        const postStatsMap = new Map();
        for (const row of postAgg) {
            const key = row._id?.platform;
            if (!key) continue;
            const entry = postStatsMap.get(key) || { published: 0, scheduled: 0, failed: 0, needsAction: 0 };
            if (row._id.status === "published") entry.published += row.count;
            else if (row._id.status === "scheduled" || row._id.status === "pending") entry.scheduled += row.count;
            else if (row._id.status === "failed") entry.failed += row.count;
            else if (row._id.status === "needs_action") entry.needsAction += row.count;
            postStatsMap.set(key, entry);
        }

        const errorsByPlatform = new Map();
        for (const err of recentErrors) {
            const key = String(err.platform || "").toLowerCase();
            if (!errorsByPlatform.has(key)) errorsByPlatform.set(key, []);
            if (errorsByPlatform.get(key).length < 5) errorsByPlatform.get(key).push(err);
        }

        const liveCapsMap = new Map(getAllPlatformCapabilities().map((c) => [c.platform, c]));
        for (const c of configs) {
            if (c.encryptedCredentials && typeof c.encryptedCredentials === "object") {
                const plain = {};
                for (const [k, v] of Object.entries(c.encryptedCredentials)) {
                    if (v) plain[k] = isEncrypted(v) ? decrypt(v) : String(v);
                }
                setDynamicPlatformCredentials(c.platform, plain);
            }
        }
        const refreshedCapsMap = new Map(getAllPlatformCapabilities().map((c) => [c.platform, c]));

        const platforms = SUPPORTED_PLATFORMS.map((p) => {
            const cfg = configMap.get(p.key);
            const liveCap = refreshedCapsMap.get(p.key) || liveCapsMap.get(p.key) || p;
            const acc = accountMap.get(p.key) || { connected: 0, errored: 0 };
            const posts = postStatsMap.get(p.key) || { published: 0, scheduled: 0, failed: 0, needsAction: 0 };
            return {
                key: p.key,
                platform: p.key,
                label: p.label,
                category: p.category,
                authType: p.authType,
                configured: Boolean(liveCap.configured),
                statusCategory: liveCap.statusCategory || p.statusCategory,
                apiVersion: cfg?.apiVersion || liveCap.apiVersion || "v1",
                scopes: cfg?.oauthScopes || liveCap.scopes || "",
                envVars: liveCap.envVars || [],
                credentialFields: liveCap.credentialFields || [],
                credentialHints: cfg?.credentialHints || {},
                portalUrl: liveCap.portalUrl || null,
                approvalNote: liveCap.approvalNote || null,
                capabilities: liveCap.capabilities || p.capabilities || {},
                status: cfg?.status || "ACTIVE",
                isEnabled: cfg ? cfg.isEnabled !== false : true,
                allowNewConnections: cfg ? cfg.allowNewConnections !== false : true,
                allowPublishing: cfg ? cfg.allowPublishing !== false : true,
                allowedPlans: cfg?.allowedPlans || [],
                scheduledPolicy: cfg?.scheduledPolicy || "pause",
                maintenanceMessage: cfg?.maintenanceMessage || null,
                pausedReason: cfg?.pausedReason || null,
                lastTestedAt: cfg?.lastTestedAt || null,
                lastTestResult: cfg?.lastTestResult || null,
                updatedBy: cfg?.updatedBy || null,
                updatedAt: cfg?.updatedAt || null,
                stats: {
                    connectedAccounts: acc.connected || 0,
                    erroredAccounts: acc.errored || 0,
                    publishedPosts: posts.published || 0,
                    scheduledPosts: posts.scheduled || 0,
                    failedPosts: posts.failed || 0,
                    needsActionPosts: posts.needsAction || 0,
                    recentErrors: errorsByPlatform.get(p.key) || [],
                },
            };
        });

        res.status(200).json({ success: true, total: platforms.length, platforms });
    } catch (error) {
        console.error("[getPlatforms] Error:", error);
        res.status(500).json({ success: false, message: "Failed to load platforms" });
    }
};

export const getPlatform = async (req, res) => {
    try {
        const platform = String(req.params.platform || "").toLowerCase();
        const spec = SUPPORTED_PLATFORMS.find((p) => p.key === platform);
        if (!spec) {
            return res.status(404).json({ success: false, message: `Unsupported platform: ${platform}` });
        }
        const config = await PlatformConfiguration.findOne({ platform }).lean();
        res.status(200).json({
            success: true,
            platform: {
                key: platform,
                label: spec.label,
                configured: spec.configured,
                status: config?.status || "ACTIVE",
                isEnabled: config ? config.isEnabled !== false : true,
                allowNewConnections: config ? config.allowNewConnections !== false : true,
                allowPublishing: config ? config.allowPublishing !== false : true,
                allowedPlans: config?.allowedPlans || [],
                scheduledPolicy: config?.scheduledPolicy || "pause",
                maintenanceMessage: config?.maintenanceMessage || null,
                pausedReason: config?.pausedReason || null,
                updatedBy: config?.updatedBy || null,
                updatedAt: config?.updatedAt || null,
            },
        });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to load platform" });
    }
};

export const updatePlatformStatus = async (req, res) => {
    try {
        const platform = String(req.params.platform || "").toLowerCase();
        if (!SUPPORTED_PLATFORMS.some((p) => p.key === platform)) {
            return res.status(404).json({ success: false, message: `Unsupported platform: ${platform}` });
        }

        const {
            status,
            isEnabled,
            allowNewConnections,
            allowPublishing,
            allowedPlans,
            scheduledPolicy,
            maintenanceMessage,
            pausedReason,
        } = req.body || {};

        if (status !== undefined && !["ACTIVE", "MAINTENANCE"].includes(status)) {
            return res.status(400).json({ success: false, message: "Status must be ACTIVE or MAINTENANCE" });
        }
        if (scheduledPolicy !== undefined && !["pause", "block"].includes(scheduledPolicy)) {
            return res.status(400).json({ success: false, message: "scheduledPolicy must be pause or block" });
        }

        const updates = {
            updatedBy: String(req.user._id),
            updatedAt: new Date(),
        };

        if (status !== undefined) updates.status = status;
        if (typeof isEnabled === "boolean") updates.isEnabled = isEnabled;
        if (typeof allowNewConnections === "boolean") updates.allowNewConnections = allowNewConnections;
        if (typeof allowPublishing === "boolean") updates.allowPublishing = allowPublishing;
        if (Array.isArray(allowedPlans)) updates.allowedPlans = allowedPlans.map((p) => String(p).toLowerCase().trim()).filter(Boolean);
        if (scheduledPolicy !== undefined) updates.scheduledPolicy = scheduledPolicy;
        if (maintenanceMessage !== undefined) updates.maintenanceMessage = maintenanceMessage ? String(maintenanceMessage).trim() : null;
        if (pausedReason !== undefined) updates.pausedReason = pausedReason ? String(pausedReason).trim() : null;

        // If transitioning explicitly to ACTIVE and no isEnabled provided, keep existing or default true;
        // if re-enabling via status === "ACTIVE" and maintenanceMessage wasn't passed, clear stale maintenanceMessage.
        if (status === "ACTIVE" && maintenanceMessage === undefined) {
            updates.maintenanceMessage = null;
        }

        const config = await PlatformConfiguration.findOneAndUpdate(
            { platform },
            { $set: updates },
            { upsert: true, new: true }
        );

        await logAudit({
            actorUserId: String(req.user._id),
            action: "platform.policy.updated",
            targetType: "PlatformConfiguration",
            targetId: platform,
            metadata: {
                status: config.status,
                isEnabled: config.isEnabled,
                allowNewConnections: config.allowNewConnections,
                allowPublishing: config.allowPublishing,
                allowedPlans: config.allowedPlans,
                scheduledPolicy: config.scheduledPolicy,
            },
            req,
        }).catch(() => {});

        res.status(200).json({
            success: true,
            message: `${platform} configuration updated`,
            platform: config,
        });
    } catch (error) {
        console.error("[updatePlatformStatus] Error:", error);
        res.status(500).json({ success: false, message: "Failed to update platform configuration" });
    }
};

/**
 * PUT /api/super-admin/platforms/:platform/credentials
 * Stores encrypted developer OAuth/API credentials inside PlatformConfiguration
 * without ever exposing plaintext values in API responses.
 */
export const updatePlatformCredentials = async (req, res) => {
    try {
        const platform = String(req.params.platform || "").toLowerCase();
        const spec = SUPPORTED_PLATFORMS.find((p) => p.key === platform);
        if (!spec) {
            return res.status(404).json({ success: false, message: `Unsupported platform: ${platform}` });
        }

        const { credentials = {}, oauthScopes, apiVersion } = req.body || {};
        if (!credentials || typeof credentials !== "object") {
            return res.status(400).json({ success: false, message: "credentials object is required." });
        }

        const existing = await PlatformConfiguration.findOne({ platform }).select("+encryptedCredentials").lean();
        const mergedEncrypted = { ...(existing?.encryptedCredentials || {}) };
        const mergedHints = { ...(existing?.credentialHints || {}) };
        const plainRuntime = {};

        for (const [k, raw] of Object.entries(credentials)) {
            const keyName = String(k || "").trim().toUpperCase();
            if (!keyName) continue;
            const val = raw === null ? "" : String(raw).trim();
            if (!val) {
                delete mergedEncrypted[keyName];
                delete mergedHints[keyName];
                continue;
            }
            mergedEncrypted[keyName] = encrypt(val);
            mergedHints[keyName] = maskApiKey(val);
            plainRuntime[keyName] = val;
        }
        setDynamicPlatformCredentials(platform, plainRuntime);

        const updated = await PlatformConfiguration.findOneAndUpdate(
            { platform },
            {
                $set: {
                    encryptedCredentials: mergedEncrypted,
                    credentialHints: mergedHints,
                    ...(oauthScopes !== undefined ? { oauthScopes: oauthScopes ? String(oauthScopes).trim() : null } : {}),
                    ...(apiVersion !== undefined ? { apiVersion: apiVersion ? String(apiVersion).trim() : null } : {}),
                    updatedBy: String(req.user._id),
                    updatedAt: new Date(),
                },
            },
            { upsert: true, new: true }
        ).select("-encryptedCredentials");

        await logAudit({
            actorUserId: String(req.user._id),
            action: "platform.credentials.updated",
            targetType: "PlatformConfiguration",
            targetId: platform,
            metadata: { updatedKeys: Object.keys(credentials) },
            req,
        }).catch(() => {});

        res.json({
            success: true,
            message: `${spec.label} developer credentials saved & encrypted.`,
            credentialHints: updated.credentialHints || {},
        });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message || "Failed to save platform credentials" });
    }
};

/**
 * POST /api/super-admin/platforms/:platform/test
 * Runs honest configuration & adapter diagnostic checks without inventing fake API status.
 */
export const testPlatformDiagnostics = async (req, res) => {
    try {
        const platform = String(req.params.platform || "").toLowerCase();
        const cap = getAllPlatformCapabilities().find((p) => p.platform === platform);
        if (!cap) {
            return res.status(404).json({ success: false, message: `Unsupported platform: ${platform}` });
        }

        const cfg = await PlatformConfiguration.findOne({ platform }).select("+encryptedCredentials").lean();
        if (cfg?.encryptedCredentials && typeof cfg.encryptedCredentials === "object") {
            const plain = {};
            for (const [k, v] of Object.entries(cfg.encryptedCredentials)) {
                if (v) plain[k] = isEncrypted(v) ? decrypt(v) : String(v);
            }
            setDynamicPlatformCredentials(platform, plain);
        }

        const refreshed = getAllPlatformCapabilities().find((p) => p.platform === platform) || cap;
        const adapter = getAdapter(platform);
        const connectedCount = await SocialAccount.countDocuments({ platform, isConnected: true }).catch(() => 0);

        let oauthUrlTest = { tested: false, ok: false, message: "Uses workspace credential / API key flow" };
        if (refreshed.authType === "oauth2") {
            if (adapter && typeof adapter.getAuthUrl === "function") {
                try {
                    const url = adapter.getAuthUrl({ state: "diagnostic-check", codeChallenge: "diagnostic-challenge" });
                    oauthUrlTest = { tested: true, ok: Boolean(url && url.startsWith("https://")), message: "Authorization URL builder verified." };
                } catch (e) {
                    oauthUrlTest = { tested: true, ok: false, message: e.message };
                }
            } else {
                oauthUrlTest = {
                    tested: true,
                    ok: refreshed.configured,
                    message: refreshed.configured ? "Controller OAuth credentials verified." : `Missing env vars: ${(refreshed.envVars || []).join(", ")}`,
                };
            }
        }

        const report = {
            platform,
            label: refreshed.label,
            configured: refreshed.configured,
            statusCategory: refreshed.statusCategory,
            authType: refreshed.authType,
            missingEnvVars: (refreshed.envVars || []).filter((k) => !process.env[k] && !(cfg?.credentialHints?.[k])),
            oauthUrlTest,
            connectedAccounts: connectedCount,
            checkedAt: new Date().toISOString(),
        };

        await PlatformConfiguration.updateOne(
            { platform },
            { $set: { lastTestedAt: new Date(), lastTestResult: report } },
            { upsert: true }
        ).catch(() => {});

        res.json({ success: true, diagnostic: report });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message || "Diagnostics failed" });
    }
};
