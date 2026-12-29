import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { verifyPlatformAccess } from "../middleware/platformAccess.js";
import { PERMISSIONS } from "../lib/rbac.js";
import { buildOAuthHandlers } from "../controllers/adapterOAuth.controller.js";
import { publishPost } from "../services/posting.service.js";
import { resolveWorkspaceOwnerId } from "../lib/rbac.js";
import { consumeQuota } from "../services/quota.service.js";
import { youtubeAdapter } from "../integrations/youtube.adapter.js";

const router = express.Router();
const handlers = buildOAuthHandlers("youtube");

router.get("/connect", handlers.connect);
router.get("/callback", handlers.callback);

router.use(authMiddleware);
router.get("/status", authorizePermissions(PERMISSIONS.socialAccounts.read), handlers.getStatus);
router.get("/diagnostics", authorizePermissions(PERMISSIONS.socialAccounts.read), (_req, res) => {
    res.json({ success: true, diagnostics: youtubeAdapter.getDiagnostics() });
});
router.get("/analytics", authorizePermissions(PERMISSIONS.analytics.read), handlers.getAnalytics);
router.post(
    "/publish",
    authorizePermissions(PERMISSIONS.content.publish),
    verifyPlatformAccess("youtube"),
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
                platform: "youtube",
            });
            res.json({ success: true, platform: "youtube", result });
        } catch (err) {
            res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
        }
    }
);

export default router;
