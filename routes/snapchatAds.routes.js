import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import { resolveAccountAccessContext } from "../ads/services/adLaunch.service.js";
import { snapchatAdsProvider } from "../ads/providers/snapchatAds.provider.js";
import AdvertisingAuditLog from "../models/advertisingAuditLog.model.js";

const router = express.Router();
router.use(authMiddleware);

async function resolveSnapAccount(req) {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const advertisingAccountId = req.query.accountId || req.body?.accountId || null;
    return resolveAccountAccessContext({ advertisingAccountId, workspaceOwnerId: ownerId, providerKey: "snapchat_ads" });
}

router.get("/capabilities", authorizePermissions(PERMISSIONS.ads.read), (_req, res) => {
    res.json({
        success: true,
        configured: snapchatAdsProvider.isConfigured(),
        apiVersion: snapchatAdsProvider.apiVersion,
        capabilities: snapchatAdsProvider.capabilities,
        policyNote: snapchatAdsProvider.approvalRequirements,
    });
});

router.get("/insights", authorizePermissions(PERMISSIONS.ads.analytics), async (req, res) => {
    try {
        const { account, accessToken } = await resolveSnapAccount(req);
        const rows = await snapchatAdsProvider.fetchInsights({ accessToken, account });
        res.json({ success: true, account: { id: account._id, name: account.accountName, currency: account.currency }, rows });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/segments", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolveSnapAccount(req);
        const segments = await snapchatAdsProvider.listSegments({ accessToken, account });
        res.json({ success: true, segments });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.post("/segments", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const { account, accessToken } = await resolveSnapAccount(req);
        const name = String(req.body?.name || "").trim();
        if (!name) return res.status(400).json({ success: false, message: "Segment name is required." });
        const segment = await snapchatAdsProvider.createSegment({ accessToken, account, name });
        await AdvertisingAuditLog.create({
            workspaceOwnerId: ownerId,
            actorUserId: String(req.user._id),
            actorEmail: req.user.email,
            action: "snapchat_ads.segment.created",
            entityType: "audience",
            entityId: String(segment?.id || name),
            provider: "snapchat_ads",
        });
        res.status(201).json({ success: true, segment });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/pixels", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolveSnapAccount(req);
        const pixels = await snapchatAdsProvider.listPixels({ accessToken, account });
        res.json({ success: true, pixels });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

export default router;
