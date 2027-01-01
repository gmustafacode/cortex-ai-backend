import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import { resolveAccountAccessContext } from "../ads/services/adLaunch.service.js";
import { xAdsProvider } from "../ads/providers/xAds.provider.js";
import AdvertisingAuditLog from "../models/advertisingAuditLog.model.js";

const router = express.Router();
router.use(authMiddleware);

async function resolveXAccount(req) {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const advertisingAccountId = req.query.accountId || req.body?.accountId || null;
    return resolveAccountAccessContext({ advertisingAccountId, workspaceOwnerId: ownerId, providerKey: "x_ads" });
}

router.get("/capabilities", authorizePermissions(PERMISSIONS.ads.read), (_req, res) => {
    res.json({
        success: true,
        configured: xAdsProvider.isConfigured(),
        apiVersion: xAdsProvider.apiVersion,
        capabilities: xAdsProvider.capabilities,
        policyNote: xAdsProvider.approvalRequirements,
    });
});

router.get("/insights", authorizePermissions(PERMISSIONS.ads.analytics), async (req, res) => {
    try {
        const { account, accessToken } = await resolveXAccount(req);
        const rows = await xAdsProvider.fetchInsights({ accessToken, account });
        res.json({ success: true, account: { id: account._id, name: account.accountName, currency: account.currency }, rows });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/funding-instruments", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolveXAccount(req);
        const instruments = await xAdsProvider.listFundingInstruments({ accessToken, account });
        res.json({ success: true, fundingInstruments: instruments });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/audiences", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolveXAccount(req);
        const audiences = await xAdsProvider.fetchTailoredAudiences({ accessToken, account });
        res.json({ success: true, audiences });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.post("/audiences", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const { account, accessToken } = await resolveXAccount(req);
        const name = String(req.body?.name || "").trim();
        if (!name) return res.status(400).json({ success: false, message: "Audience name is required." });
        const audience = await xAdsProvider.createTailoredAudience({ accessToken, account, name, listType: req.body?.listType || "EMAIL" });
        await AdvertisingAuditLog.create({
            workspaceOwnerId: ownerId,
            actorUserId: String(req.user._id),
            actorEmail: req.user.email,
            action: "x_ads.audience.created",
            entityType: "audience",
            entityId: String(audience?.id || name),
            provider: "x_ads",
        });
        res.status(201).json({ success: true, audience });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/pixels", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolveXAccount(req);
        const pixels = await xAdsProvider.listConversionTags({ accessToken, account });
        res.json({ success: true, pixels });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

export default router;
