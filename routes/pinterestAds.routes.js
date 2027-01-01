import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import { resolveAccountAccessContext } from "../ads/services/adLaunch.service.js";
import { pinterestAdsProvider } from "../ads/providers/pinterestAds.provider.js";
import AdvertisingAuditLog from "../models/advertisingAuditLog.model.js";

const router = express.Router();
router.use(authMiddleware);

async function resolvePinterestAccount(req) {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const advertisingAccountId = req.query.accountId || req.body?.accountId || null;
    return resolveAccountAccessContext({ advertisingAccountId, workspaceOwnerId: ownerId, providerKey: "pinterest_ads" });
}

router.get("/capabilities", authorizePermissions(PERMISSIONS.ads.read), (_req, res) => {
    res.json({
        success: true,
        configured: pinterestAdsProvider.isConfigured(),
        apiVersion: pinterestAdsProvider.apiVersion,
        capabilities: pinterestAdsProvider.capabilities,
        policyNote: pinterestAdsProvider.approvalRequirements,
    });
});

router.get("/insights", authorizePermissions(PERMISSIONS.ads.analytics), async (req, res) => {
    try {
        const { account, accessToken } = await resolvePinterestAccount(req);
        const rows = await pinterestAdsProvider.fetchInsights({ accessToken, account });
        res.json({ success: true, account: { id: account._id, name: account.accountName, currency: account.currency }, rows });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/audiences", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolvePinterestAccount(req);
        const audiences = await pinterestAdsProvider.listAudiences({ accessToken, account });
        res.json({ success: true, audiences });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.post("/audiences", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const { account, accessToken } = await resolvePinterestAccount(req);
        const name = String(req.body?.name || "").trim();
        if (!name) return res.status(400).json({ success: false, message: "Audience name is required." });
        const audience = await pinterestAdsProvider.createAudience({
            accessToken,
            account,
            name,
            audienceType: req.body?.audienceType || "CUSTOMER_LIST",
        });
        await AdvertisingAuditLog.create({
            workspaceOwnerId: ownerId,
            actorUserId: String(req.user._id),
            actorEmail: req.user.email,
            action: "pinterest_ads.audience.created",
            entityType: "audience",
            entityId: String(audience?.id || name),
            provider: "pinterest_ads",
        });
        res.status(201).json({ success: true, audience });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/conversion-tags", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolvePinterestAccount(req);
        const tags = await pinterestAdsProvider.listConversionTags({ accessToken, account });
        res.json({ success: true, conversionTags: tags });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/pins", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { accessToken } = await resolvePinterestAccount(req);
        const pins = await pinterestAdsProvider.listPins({ accessToken });
        res.json({ success: true, pins });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

export default router;
