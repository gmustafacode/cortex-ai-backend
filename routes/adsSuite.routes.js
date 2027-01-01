import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import AdvertisingCreative from "../models/advertisingCreative.model.js";
import AdvertisingAudience from "../models/advertisingAudience.model.js";
import AdvertisingConversionSource from "../models/advertisingConversionSource.model.js";
import AdvertisingAccount from "../models/advertisingAccount.model.js";
import AdvertisingAuditLog from "../models/advertisingAuditLog.model.js";
import {
    validateCreativeSpec,
    detectAudienceOverlap,
    aggregateCrossPlatformAnalytics,
    syncLiveProviderInsightsForAccount,
} from "../ads/services/adsSuite.service.js";
import { resolveAccountAccessContext } from "../ads/services/adLaunch.service.js";
import { getAdProvider } from "../ads/providers/adProvider.registry.js";
import { getProviderCampaignSpec } from "../ads/providerSpecs.js";
import { routeAiRequest } from "../services/aiProvider.service.js";

const router = express.Router();
router.use(authMiddleware);

// ─── Stage 16 (Phase 7): Creative Studio ───────────────────────────────────
router.get("/creatives", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const filter = { workspaceOwnerId: ownerId };
        if (req.query.provider && req.query.provider !== "all") filter.provider = String(req.query.provider).toLowerCase();
        const creatives = await AdvertisingCreative.find(filter).sort({ updatedAt: -1 }).limit(100).lean();
        res.json({ success: true, creatives });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/creatives", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const body = req.body || {};
        const check = validateCreativeSpec(body);
        const creative = await AdvertisingCreative.create({
            workspaceOwnerId: ownerId,
            createdByUserId: req.user._id,
            name: String(body.name || "Untitled Creative").trim(),
            provider: String(body.provider || "meta_ads").toLowerCase(),
            format: body.format || "single_image",
            primaryText: String(body.primaryText || ""),
            headline: String(body.headline || ""),
            headlines: Array.isArray(body.headlines) ? body.headlines : [],
            description: String(body.description || ""),
            descriptions: Array.isArray(body.descriptions) ? body.descriptions : [],
            callToAction: body.callToAction || "LEARN_MORE",
            destinationUrl: String(body.destinationUrl || ""),
            mediaAssetIds: Array.isArray(body.mediaAssetIds) ? body.mediaAssetIds : [],
            mediaUrls: Array.isArray(body.mediaUrls) ? body.mediaUrls : [],
            tags: Array.isArray(body.tags) ? body.tags : [],
            aiGenerated: Boolean(body.aiGenerated),
            aiProviderUsed: body.aiProviderUsed || null,
            validationStatus: check.status,
            validationIssues: check.issues,
        });
        res.status(201).json({ success: true, creative, validation: check });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

router.post("/creatives/generate-ai", authorizePermissions(PERMISSIONS.ai.generate), async (req, res) => {
    try {
        const { provider = "meta_ads", objective = "TRAFFIC", productOrOffer = "", targetAudience = "", destinationUrl = "", tone = "Persuasive" } = req.body || {};
        if (!String(productOrOffer || "").trim()) {
            return res.status(400).json({ success: false, message: "Describe the product or campaign offer first." });
        }
        const spec = getProviderCampaignSpec(provider);
        const limits = spec?.textLimits || { primaryTextMax: 125, headlineMax: 40, descriptionMax: 90 };

        const prompt = `Create paid advertising copy for ${spec?.label || provider} with objective ${objective}.
Offer/Product: ${productOrOffer}
Audience: ${targetAudience || "Relevant buyers"}
Tone: ${tone}
Strict limits: primaryText <= ${limits.primaryTextMax} chars, headline <= ${limits.headlineMax} chars, description <= ${limits.descriptionMax} chars.
Avoid guaranteed outcomes, fake statistics, or clickbait.
Return JSON ONLY matching:
{"primaryText":"...","headline":"...","headlines":["...","...","..."],"description":"...","descriptions":["...","..."],"callToAction":"LEARN_MORE","suggestedTags":["..."]}`;

        const aiResult = await routeAiRequest({
            messages: [
                { role: "system", content: "You are a compliant performance marketing copywriter. Return strictly valid JSON with no guarantees or fabricated claims." },
                { role: "user", content: prompt },
            ],
            taskType: "ad_creative",
            agentName: "ads_creative_studio",
            json: true,
            maxTokens: 700,
        });

        let data = aiResult.parsed || null;
        if (!data && aiResult.content) {
            const match = String(aiResult.content).match(/\{[\s\S]*\}/);
            if (match) {
                try { data = JSON.parse(match[0]); } catch { data = {}; }
            }
        }
        data = data || {};
        res.json({
            success: true,
            providerUsed: aiResult.provider,
            modelUsed: aiResult.modelUsed,
            copy: {
                primaryText: String(data.primaryText || "").slice(0, limits.primaryTextMax),
                headline: String(data.headline || "").slice(0, limits.headlineMax),
                headlines: Array.isArray(data.headlines) ? data.headlines.map((x) => String(x).slice(0, limits.headlineMax)) : [],
                description: String(data.description || "").slice(0, limits.descriptionMax),
                descriptions: Array.isArray(data.descriptions) ? data.descriptions.map((x) => String(x).slice(0, limits.descriptionMax)) : [],
                callToAction: data.callToAction || "LEARN_MORE",
                destinationUrl,
                suggestedTags: Array.isArray(data.suggestedTags) ? data.suggestedTags : [],
            },
        });
    } catch (err) {
        res.status(err.status || 503).json({
            success: false,
            code: err.code || "AI_UNAVAILABLE",
            message: err.message || "No configured AI provider available for ad copy generation.",
        });
    }
});

router.delete("/creatives/:id", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const deleted = await AdvertisingCreative.findOneAndDelete({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!deleted) return res.status(404).json({ success: false, message: "Creative not found." });
        res.json({ success: true, deletedId: req.params.id });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ─── Stage 17 (Phase 8): Audience Management ───────────────────────────────
router.get("/audiences", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const filter = { workspaceOwnerId: ownerId };
        if (req.query.provider && req.query.provider !== "all") filter.provider = String(req.query.provider).toLowerCase();
        const audiences = await AdvertisingAudience.find(filter).sort({ updatedAt: -1 }).limit(150).lean();
        res.json({ success: true, audiences, overlapWarnings: detectAudienceOverlap(audiences) });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/audiences", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const body = req.body || {};
        if (!body.name || !String(body.name).trim()) {
            return res.status(400).json({ success: false, message: "Audience name is required." });
        }
        const audience = await AdvertisingAudience.create({
            workspaceOwnerId: ownerId,
            advertisingAccountId: body.advertisingAccountId || null,
            provider: String(body.provider || "meta_ads").toLowerCase(),
            name: String(body.name).trim(),
            audienceType: body.audienceType || "custom",
            source: body.source || "local_builder",
            retentionDays: Number(body.retentionDays) || 180,
            ruleSummary: String(body.ruleSummary || ""),
            targetingSpec: body.targetingSpec || {},
            excludedAudienceIds: Array.isArray(body.excludedAudienceIds) ? body.excludedAudienceIds : [],
            status: "ready",
        });
        res.status(201).json({ success: true, audience });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

router.post("/audiences/sync", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const accountId = req.body?.accountId;
        const { account, accessToken } = await resolveAccountAccessContext({
            advertisingAccountId: accountId,
            workspaceOwnerId: ownerId,
        });
        const provider = getAdProvider(account.provider);
        const fn =
            provider?.listAudiences ||
            provider?.fetchMatchedAudiences ||
            provider?.fetchTailoredAudiences ||
            provider?.listSegments ||
            provider?.listCustomAudiences ||
            null;

        if (!fn) {
            return res.status(501).json({
                success: false,
                code: "AUDIENCE_SYNC_UNSUPPORTED",
                message: `Provider ${account.provider} audience listing is not implemented for this account.`,
            });
        }

        const remote = await fn.call(provider, { accessToken, account });
        let upserted = 0;
        for (const item of remote || []) {
            const extId = String(item.id || item.Id || item.resourceName || "");
            if (!extId) continue;
            await AdvertisingAudience.findOneAndUpdate(
                { workspaceOwnerId: ownerId, provider: account.provider, externalAudienceId: extId },
                {
                    $set: {
                        workspaceOwnerId: ownerId,
                        advertisingAccountId: account._id,
                        provider: account.provider,
                        externalAudienceId: extId,
                        name: item.name || item.Name || `Audience ${extId}`,
                        source: "provider_sync",
                        estimatedSize: item.approximate_count || item.approximate_size || null,
                        status: "synced",
                        lastSyncedAt: new Date(),
                    },
                },
                { upsert: true }
            );
            upserted++;
        }
        res.json({ success: true, syncedCount: upserted });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.delete("/audiences/:id", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const deleted = await AdvertisingAudience.findOneAndDelete({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!deleted) return res.status(404).json({ success: false, message: "Audience not found." });
        res.json({ success: true, deletedId: req.params.id });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ─── Stage 18 (Phase 9): Conversion Tracking (Pixels & CAPI) ───────────────
router.get("/conversions", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const filter = { workspaceOwnerId: ownerId };
        if (req.query.provider && req.query.provider !== "all") filter.provider = String(req.query.provider).toLowerCase();
        const sources = await AdvertisingConversionSource.find(filter).sort({ updatedAt: -1 }).lean();
        res.json({ success: true, sources });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/conversions", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const { provider, trackingType, name, externalPixelId, advertisingAccountId, capiEnabled, attributionWindowDays } = req.body || {};
        if (!name || !externalPixelId) {
            return res.status(400).json({ success: false, message: "Tracking source name and external Pixel/Conversion ID are required." });
        }
        const source = await AdvertisingConversionSource.create({
            workspaceOwnerId: ownerId,
            advertisingAccountId: advertisingAccountId || null,
            provider: String(provider || "meta_ads").toLowerCase(),
            trackingType: trackingType || "meta_pixel",
            name: String(name).trim(),
            externalPixelId: String(externalPixelId).trim(),
            capiEnabled: Boolean(capiEnabled),
            attributionWindowDays: Number(attributionWindowDays) || 7,
        });
        await AdvertisingAuditLog.create({
            workspaceOwnerId: ownerId,
            actorUserId: String(req.user._id),
            actorEmail: req.user.email,
            action: "conversion_source.created",
            entityType: "conversion_source",
            entityId: String(source._id),
            provider: source.provider,
        });
        res.status(201).json({ success: true, source });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

router.post("/conversions/:id/test-event", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const source = await AdvertisingConversionSource.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!source) return res.status(404).json({ success: false, message: "Conversion source not found." });

        const provider = getAdProvider(source.provider);
        if (!provider || !provider.isConfigured()) {
            source.status = "needs_verification";
            source.lastTestEventAt = new Date();
            source.lastTestResult = { ok: false, code: "AD_PROVIDER_NOT_CONFIGURED", message: `${source.provider} credentials are not configured on server.` };
            await source.save();
            return res.status(503).json({ success: false, code: "AD_PROVIDER_NOT_CONFIGURED", message: source.lastTestResult.message });
        }

        const { accessToken } = await resolveAccountAccessContext({
            advertisingAccountId: source.advertisingAccountId,
            workspaceOwnerId: ownerId,
            providerKey: source.provider,
        });

        const dispatchFn = provider.sendCapiEvent || provider.sendConversionEvent || provider.sendConversionsEvent;
        if (typeof dispatchFn !== "function") {
            return res.status(501).json({
                success: false,
                code: "CAPI_DISPATCH_UNSUPPORTED",
                message: `Server-side CAPI test event dispatch is not supported for ${source.provider} on this endpoint.`,
            });
        }

        const result = await dispatchFn.call(provider, {
            accessToken,
            pixelId: source.externalPixelId,
            testMode: true,
            eventId: `test_${Date.now()}`,
        });

        source.status = "verified";
        source.lastTestEventAt = new Date();
        source.lastTestResult = { ok: true, result };
        await source.save();
        res.json({ success: true, source, result });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code || "TEST_EVENT_FAILED", message: err.message });
    }
});

router.delete("/conversions/:id", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const deleted = await AdvertisingConversionSource.findOneAndDelete({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!deleted) return res.status(404).json({ success: false, message: "Conversion source not found." });
        res.json({ success: true, deletedId: req.params.id });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ─── Stage 19 (Phase 10): Cross-Platform Ads Analytics ───────────────────────
router.get("/analytics/cross-platform", authorizePermissions(PERMISSIONS.ads.analytics), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const data = await aggregateCrossPlatformAnalytics({
            workspaceOwnerId: ownerId,
            provider: req.query.provider ? String(req.query.provider) : null,
            from: req.query.from || null,
            to: req.query.to || null,
        });
        res.json({ success: true, ...data });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/analytics/sync", authorizePermissions(PERMISSIONS.ads.analytics), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const accountId = req.body?.accountId;
        if (accountId) {
            const synced = await syncLiveProviderInsightsForAccount({ accountId, workspaceOwnerId: ownerId });
            return res.json({ success: true, results: [synced] });
        }

        const accounts = await AdvertisingAccount.find({ workspaceOwnerId: ownerId, status: "active", isSelected: true }).lean();
        if (accounts.length === 0) {
            return res.status(400).json({ success: false, message: "No active authorized Ad Accounts connected to sync." });
        }

        const results = [];
        for (const acc of accounts) {
            try {
                results.push(await syncLiveProviderInsightsForAccount({ accountId: acc._id, workspaceOwnerId: ownerId }));
            } catch (e) {
                results.push({ provider: acc.provider, accountId: acc._id, error: e.message, code: e.code });
            }
        }
        res.json({ success: true, results });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/analytics/export/csv", authorizePermissions(PERMISSIONS.ads.analytics), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const data = await aggregateCrossPlatformAnalytics({ workspaceOwnerId: ownerId, provider: req.query.provider });
        const headers = ["Date", "Provider", "Campaign", "Currency", "Spend", "Impressions", "Clicks", "CTR%", "CPC", "CPM", "Conversions", "CPA", "ROAS"];
        const rows = (data.snapshots || []).map((s) => [
            s.dateBucket,
            s.provider,
            `"${String(s.campaignName || s.externalCampaignId || "Account").replace(/"/g, '""')}"`,
            s.currency,
            s.spend,
            s.impressions,
            s.clicks,
            s.ctr,
            s.cpc,
            s.cpm,
            s.conversions,
            s.cpa ?? "",
            s.roas ?? "",
        ]);
        const csv = [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="cortex-ads-analytics-${new Date().toISOString().slice(0, 10)}.csv"`);
        res.send(csv);
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
