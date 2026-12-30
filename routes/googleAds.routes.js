import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import { resolveAccountAccessContext } from "../ads/services/adLaunch.service.js";
import { googleAdsProvider } from "../ads/providers/googleAds.provider.js";
import AdvertisingAuditLog from "../models/advertisingAuditLog.model.js";

const router = express.Router();
router.use(authMiddleware);

async function resolveGoogleAccount(req) {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const advertisingAccountId = req.query.accountId || req.body?.accountId || null;
    return resolveAccountAccessContext({
        advertisingAccountId,
        workspaceOwnerId: ownerId,
        providerKey: "google_ads",
    });
}

router.get("/capabilities", authorizePermissions(PERMISSIONS.ads.read), (_req, res) => {
    res.json({
        success: true,
        configured: googleAdsProvider.isConfigured(),
        apiVersion: googleAdsProvider.apiVersion,
        capabilities: googleAdsProvider.capabilities,
        youtubeAdvertisingPolicy: {
            supportedCreationType: "DEMAND_GEN",
            legacyVideoApiLimitation:
                "YouTube advertising runs through Google Ads API. Demand Gen supports programmatic campaign creation for YouTube In-Stream/Shorts/Discover. Legacy VIDEO campaigns retrieved via GAQL are read/report and pause/resume only in Google Ads API.",
        },
    });
});

router.get("/insights", authorizePermissions(PERMISSIONS.ads.analytics), async (req, res) => {
    try {
        const { account, accessToken } = await resolveGoogleAccount(req);
        const dateRange = String(req.query.dateRange || "LAST_30_DAYS");
        const rows = await googleAdsProvider.fetchInsights({ accessToken, account, dateRange });
        res.json({
            success: true,
            account: {
                id: account._id,
                name: account.accountName,
                currency: account.currency,
                timezone: account.timezone,
            },
            campaigns: rows,
        });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/conversions", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolveGoogleAccount(req);
        const actions = await googleAdsProvider.listConversionActions({ accessToken, account });
        res.json({ success: true, conversionActions: actions });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.post("/conversions", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const { account, accessToken } = await resolveGoogleAccount(req);
        const name = String(req.body?.name || "").trim();
        if (!name) return res.status(400).json({ success: false, message: "Conversion action name is required." });

        const created = await googleAdsProvider.createConversionAction({
            accessToken,
            account,
            name,
            category: req.body?.category || "LEAD",
            type: req.body?.type || "WEBPAGE",
        });

        await AdvertisingAuditLog.create({
            workspaceOwnerId: ownerId,
            actorUserId: String(req.user._id),
            actorEmail: req.user.email,
            action: "google_ads.conversion_action.created",
            entityType: "conversion_source",
            entityId: String(created.resourceName || name),
            provider: "google_ads",
        });

        res.status(201).json({ success: true, conversionAction: created });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

export default router;
