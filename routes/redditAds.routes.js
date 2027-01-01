import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import { resolveAccountAccessContext } from "../ads/services/adLaunch.service.js";
import { redditAdsProvider } from "../ads/providers/redditAds.provider.js";

const router = express.Router();
router.use(authMiddleware);

async function resolveRedditAccount(req) {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const advertisingAccountId = req.query.accountId || req.body?.accountId || null;
    return resolveAccountAccessContext({ advertisingAccountId, workspaceOwnerId: ownerId, providerKey: "reddit_ads" });
}

router.get("/capabilities", authorizePermissions(PERMISSIONS.ads.read), (_req, res) => {
    res.json({
        success: true,
        configured: redditAdsProvider.isConfigured(),
        apiVersion: redditAdsProvider.apiVersion,
        capabilities: redditAdsProvider.capabilities,
        policyNote: redditAdsProvider.approvalRequirements,
    });
});

router.get("/insights", authorizePermissions(PERMISSIONS.ads.analytics), async (req, res) => {
    try {
        const { account, accessToken } = await resolveRedditAccount(req);
        const rows = await redditAdsProvider.fetchInsights({ accessToken, account });
        res.json({ success: true, account: { id: account._id, name: account.accountName, currency: account.currency }, rows });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/audiences", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolveRedditAccount(req);
        const audiences = await redditAdsProvider.listCustomAudiences({ accessToken, account });
        res.json({ success: true, audiences });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/pixels", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolveRedditAccount(req);
        const pixels = await redditAdsProvider.listPixels({ accessToken, account });
        res.json({ success: true, pixels });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/subreddits", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const q = String(req.query.q || "").trim();
        if (!q) return res.json({ success: true, subreddits: [] });
        const { accessToken } = await resolveRedditAccount(req);
        const subreddits = await redditAdsProvider.searchSubreddits({ accessToken, query: q });
        res.json({ success: true, subreddits });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

export default router;
