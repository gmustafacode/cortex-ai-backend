import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import { resolveAccountAccessContext } from "../ads/services/adLaunch.service.js";
import { tiktokAdsProvider } from "../ads/providers/tiktokAds.provider.js";
import AdvertisingAuditLog from "../models/advertisingAuditLog.model.js";

const router = express.Router();
router.use(authMiddleware);

async function resolveTikTokAccount(req) {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const advertisingAccountId = req.query.accountId || req.body?.accountId || null;
    return resolveAccountAccessContext({
        advertisingAccountId,
        workspaceOwnerId: ownerId,
        providerKey: "tiktok_ads",
    });
}

router.get("/capabilities", authorizePermissions(PERMISSIONS.ads.read), (_req, res) => {
    res.json({
        success: true,
        configured: tiktokAdsProvider.isConfigured(),
        apiVersion: tiktokAdsProvider.apiVersion,
        capabilities: tiktokAdsProvider.capabilities,
        policyNote:
            "TikTok Marketing API v1.3 is separate from organic TikTok Login Kit. Spark Ads require an authorized creator item code (tiktokAuthCode); initial campaigns launch in DISABLE (paused) state unless explicitly enabled.",
    });
});

router.get("/insights", authorizePermissions(PERMISSIONS.ads.analytics), async (req, res) => {
    try {
        const { account, accessToken } = await resolveTikTokAccount(req);
        const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
        const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
        const dataLevel = String(req.query.level || "AUCTION_CAMPAIGN");
        const rows = await tiktokAdsProvider.fetchInsights({ accessToken, account, startDate, endDate, dataLevel });
        res.json({
            success: true,
            account: {
                id: account._id,
                name: account.accountName,
                currency: account.currency,
                timezone: account.timezone,
            },
            rows,
        });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/audiences", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolveTikTokAccount(req);
        const audiences = await tiktokAdsProvider.listCustomAudiences({ accessToken, account });
        res.json({ success: true, audiences });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.post("/audiences", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const { account, accessToken } = await resolveTikTokAccount(req);
        const name = String(req.body?.name || "").trim();
        if (!name) return res.status(400).json({ success: false, message: "Audience name is required." });

        const created = await tiktokAdsProvider.createCustomAudience({
            accessToken,
            account,
            name,
            audienceType: req.body?.audienceType || "CUSTOMER_FILE",
        });

        await AdvertisingAuditLog.create({
            workspaceOwnerId: ownerId,
            actorUserId: String(req.user._id),
            actorEmail: req.user.email,
            action: "tiktok_ads.audience.created",
            entityType: "audience",
            entityId: String(created?.custom_audience_id || name),
            provider: "tiktok_ads",
        });

        res.status(201).json({ success: true, audience: created });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/pixels", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolveTikTokAccount(req);
        const pixels = await tiktokAdsProvider.listPixels({ accessToken, account });
        res.json({ success: true, pixels });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.post("/events", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const { account, accessToken } = await resolveTikTokAccount(req);
        const pixelCode = String(req.body?.pixelCode || account.assets?.pixels?.[0]?.code || account.assets?.pixels?.[0]?.id || "").trim();
        const eventName = String(req.body?.eventName || "CompletePayment").trim();
        if (!pixelCode) {
            return res.status(400).json({ success: false, message: "TikTok pixelCode is required to dispatch Events API payloads." });
        }

        const result = await tiktokAdsProvider.sendConversionEvent({
            accessToken,
            pixelCode,
            eventName,
            eventId: req.body?.eventId,
            context: req.body?.context,
            properties: req.body?.properties,
            testEventCode: req.body?.testEventCode || null,
        });

        await AdvertisingAuditLog.create({
            workspaceOwnerId: ownerId,
            actorUserId: String(req.user._id),
            actorEmail: req.user.email,
            action: "tiktok_ads.events_api.dispatched",
            entityType: "conversion_source",
            entityId: pixelCode,
            provider: "tiktok_ads",
            details: { eventName, hasTestCode: Boolean(req.body?.testEventCode) },
        });

        res.json({ success: true, result });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/catalogs", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolveTikTokAccount(req);
        const bcId = String(req.query.bcId || account.assets?.businessCenterIds?.[0]?.id || "").trim();
        if (!bcId) {
            return res.status(400).json({ success: false, message: "No TikTok Business Center ID found on this advertiser account." });
        }
        const catalogs = await tiktokAdsProvider.listCatalogs({ accessToken, bcId });
        res.json({ success: true, catalogs });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/ad-review", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolveTikTokAccount(req);
        const adIds = req.query.adIds
            ? String(req.query.adIds).split(",").map((s) => s.trim()).filter(Boolean)
            : [];
        const ads = await tiktokAdsProvider.fetchAdReviewStatus({ accessToken, account, adIds });
        res.json({ success: true, ads });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

export default router;
