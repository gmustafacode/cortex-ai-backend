import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import { resolveAccountAccessContext } from "../ads/services/adLaunch.service.js";
import { metaAdsProvider } from "../ads/providers/metaAds.provider.js";
import AdvertisingAuditLog from "../models/advertisingAuditLog.model.js";

const router = express.Router();
router.use(authMiddleware);

async function resolveMetaAccount(req) {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const advertisingAccountId = req.query.accountId || req.body?.accountId || null;
    return resolveAccountAccessContext({
        advertisingAccountId,
        workspaceOwnerId: ownerId,
        providerKey: "meta_ads",
    });
}

router.get("/diagnostics", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolveMetaAccount(req);
        const diagnostics = await metaAdsProvider.getDiagnostics({
            accessToken,
            externalAccountId: account.externalAccountId,
        });
        res.json({ success: true, account, diagnostics });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/insights", authorizePermissions(PERMISSIONS.ads.analytics), async (req, res) => {
    try {
        const { account, accessToken } = await resolveMetaAccount(req);
        const datePreset = String(req.query.datePreset || "last_30d");
        const level = String(req.query.level || "campaign");
        const breakdowns = req.query.breakdowns
            ? String(req.query.breakdowns).split(",").map((b) => b.trim()).filter(Boolean)
            : [];
        const rows = await metaAdsProvider.fetchInsights({
            accessToken,
            externalAccountId: account.externalAccountId,
            datePreset,
            breakdowns,
            level,
        });
        res.json({ success: true, account: { id: account._id, name: account.accountName, currency: account.currency }, insights: rows });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/audiences", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolveMetaAccount(req);
        const audiences = await metaAdsProvider.listCustomAudiences({
            accessToken,
            externalAccountId: account.externalAccountId,
        });
        res.json({ success: true, audiences });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.post("/audiences", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const { account, accessToken } = await resolveMetaAccount(req);
        const name = String(req.body?.name || "").trim();
        if (!name) return res.status(400).json({ success: false, message: "Audience name is required." });

        const created = await metaAdsProvider.createCustomAudience({
            accessToken,
            externalAccountId: account.externalAccountId,
            name,
            subtype: req.body?.subtype || "CUSTOM",
            description: req.body?.description || "",
        });
        await AdvertisingAuditLog.create({
            workspaceOwnerId: ownerId,
            actorUserId: String(req.user._id),
            actorEmail: req.user.email,
            action: "meta.audience.created",
            entityType: "audience",
            entityId: String(created.id || name),
            provider: "meta_ads",
        });
        res.status(201).json({ success: true, audience: created });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/catalogs", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolveMetaAccount(req);
        const businessId = String(req.query.businessId || account.assets?.businessPortfolios?.[0]?.id || "").trim();
        if (!businessId) {
            return res.status(400).json({
                success: false,
                message: "No Meta Business Portfolio ID available on this ad account.",
            });
        }
        const catalogs = await metaAdsProvider.listCatalogs({ accessToken, businessId });
        res.json({ success: true, catalogs });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/lead-forms", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolveMetaAccount(req);
        const pageId = String(req.query.pageId || account.assets?.facebookPages?.[0]?.id || "").trim();
        if (!pageId) {
            return res.status(400).json({ success: false, message: "No connected Facebook Page selected on this ad account." });
        }
        const forms = await metaAdsProvider.listLeadForms({ accessToken, pageId });
        res.json({ success: true, forms });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/leads/:formId", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { accessToken } = await resolveMetaAccount(req);
        const leads = await metaAdsProvider.fetchLeads({ accessToken, formId: req.params.formId });
        res.json({ success: true, leads });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.post("/capi/events", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const { account, accessToken } = await resolveMetaAccount(req);
        const pixelId = String(req.body?.pixelId || account.assets?.pixels?.[0]?.id || "").trim();
        const events = Array.isArray(req.body?.events) ? req.body.events : [];
        if (!pixelId || events.length === 0) {
            return res.status(400).json({ success: false, message: "pixelId and events array are required." });
        }
        const response = await metaAdsProvider.sendConversionEvent({
            accessToken,
            pixelId,
            events,
            testEventCode: req.body?.testEventCode || null,
        });
        res.json({ success: true, response });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/previews/:adId", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { accessToken } = await resolveMetaAccount(req);
        const format = String(req.query.adFormat || "DESKTOP_FEED_STANDARD");
        const previews = await metaAdsProvider.generatePreview({
            accessToken,
            externalAdId: req.params.adId,
            adFormat: format,
        });
        res.json({ success: true, previews });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

export default router;
