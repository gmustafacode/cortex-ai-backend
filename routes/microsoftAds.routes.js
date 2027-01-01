import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import { resolveAccountAccessContext } from "../ads/services/adLaunch.service.js";
import { microsoftAdsProvider } from "../ads/providers/microsoftAds.provider.js";
import AdvertisingAuditLog from "../models/advertisingAuditLog.model.js";

const router = express.Router();
router.use(authMiddleware);

async function resolveMsAccount(req) {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const advertisingAccountId = req.query.accountId || req.body?.accountId || null;
    return resolveAccountAccessContext({ advertisingAccountId, workspaceOwnerId: ownerId, providerKey: "microsoft_ads" });
}

router.get("/capabilities", authorizePermissions(PERMISSIONS.ads.read), (_req, res) => {
    res.json({
        success: true,
        configured: microsoftAdsProvider.isConfigured(),
        apiVersion: microsoftAdsProvider.apiVersion,
        capabilities: microsoftAdsProvider.capabilities,
        policyNote: microsoftAdsProvider.approvalRequirements,
    });
});

router.get("/campaigns", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolveMsAccount(req);
        const campaigns = await microsoftAdsProvider.listCampaigns({ accessToken, account });
        res.json({ success: true, account: { id: account._id, name: account.accountName, currency: account.currency }, campaigns });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/audiences", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolveMsAccount(req);
        const audiences = await microsoftAdsProvider.listAudiences({ accessToken, account });
        res.json({ success: true, audiences });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/uet-tags", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolveMsAccount(req);
        const tags = await microsoftAdsProvider.listUetTags({ accessToken, account });
        res.json({ success: true, uetTags: tags });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.post("/uet-tags", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const { account, accessToken } = await resolveMsAccount(req);
        const name = String(req.body?.name || "").trim();
        if (!name) return res.status(400).json({ success: false, message: "UET Tag name is required." });
        const tag = await microsoftAdsProvider.createUetTag({ accessToken, account, name, description: req.body?.description || "" });
        await AdvertisingAuditLog.create({
            workspaceOwnerId: ownerId,
            actorUserId: String(req.user._id),
            actorEmail: req.user.email,
            action: "microsoft_ads.uet_tag.created",
            entityType: "conversion_source",
            entityId: String(tag?.Id || name),
            provider: "microsoft_ads",
        });
        res.status(201).json({ success: true, uetTag: tag });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

export default router;
