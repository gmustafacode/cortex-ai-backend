import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { verifyPlatformAccess } from "../middleware/platformAccess.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import { buildOAuthHandlers } from "../controllers/adapterOAuth.controller.js";
import { publishPost } from "../services/posting.service.js";
import { consumeQuota } from "../services/quota.service.js";
import SocialAccount from "../models/socialAccount.model.js";
import { resolveAccountAccessToken } from "../integrations/adapter.interface.js";
import { tiktokAdapter } from "../integrations/tiktok.adapter.js";

const router = express.Router();
const handlers = buildOAuthHandlers("tiktok");

router.get("/connect", handlers.connect);
router.get("/callback", handlers.callback);

router.use(authMiddleware);
router.get("/status", authorizePermissions(PERMISSIONS.socialAccounts.read), handlers.getStatus);
router.post(
    "/publish",
    authorizePermissions(PERMISSIONS.content.publish),
    verifyPlatformAccess("tiktok"),
    async (req, res) => {
        try {
            const ownerId = resolveWorkspaceOwnerId(req.user);
            const quota = await consumeQuota(ownerId, "posts_published", 1);
            if (!quota.allowed) {
                return res.status(402).json({
                    success: false,
                    code: "QUOTA_EXCEEDED",
                    message: `Monthly publishing limit reached (${quota.used}/${quota.limit}).`,
                });
            }
            const result = await publishPost({
                ...req.body,
                userId: req.user._id,
                platform: "tiktok",
            });
            res.json({ success: true, platform: "tiktok", result });
        } catch (err) {
            res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
        }
    }
);
router.get("/publish-status/:publishId", authorizePermissions(PERMISSIONS.content.read), async (req, res) => {
    try {
        const account = await SocialAccount.findOne({ userId: req.userId, platform: "tiktok", isConnected: true });
        if (!account) return res.status(404).json({ success: false, message: "TikTok account not connected." });
        const status = await tiktokAdapter.getPublishStatus({
            publishId: req.params.publishId,
            accessToken: resolveAccountAccessToken(account),
        });
        res.json({ success: true, status });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

export default router;
