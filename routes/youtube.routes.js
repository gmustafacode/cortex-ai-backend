import express from "express";
import multer from "multer";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { verifyPlatformAccess } from "../middleware/platformAccess.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import { buildOAuthHandlers } from "../controllers/adapterOAuth.controller.js";
import { publishPost } from "../services/posting.service.js";
import { consumeQuota } from "../services/quota.service.js";
import { youtubeAdapter } from "../integrations/youtube.adapter.js";
import Post from "../models/post.model.js";

const router = express.Router();
const handlers = buildOAuthHandlers("youtube");

const ALLOWED_VIDEO_MIMES = new Set([
    "video/mp4",
    "video/quicktime",
    "video/webm",
    "video/x-msvideo",
    "video/x-matroska",
]);

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 1024 * 1024 * 50 },
    fileFilter: (_req, file, cb) => {
        if (!ALLOWED_VIDEO_MIMES.has(file.mimetype)) {
            return cb(new Error(`Unsupported video type: ${file.mimetype}`));
        }
        cb(null, true);
    },
});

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
    upload.single("video"),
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

            const body = req.body || {};
            const parsedTags = Array.isArray(body.tags)
                ? body.tags
                : typeof body.tags === "string"
                    ? body.tags.split(",").map((t) => t.trim()).filter(Boolean)
                    : [];

            const postPayload = {
                ...body,
                userId: req.user._id,
                platform: "youtube",
                postType: body.postType || (body.isShort === "true" || body.isShort === true ? "SHORT" : "VIDEO"),
                isShort: body.isShort === "true" || body.isShort === true || String(body.postType || "").toUpperCase() === "SHORT",
                contentText: body.contentText || body.description || body.content || body.title || "",
                mediaUrl: body.mediaUrl || body.videoUrl || null,
                tags: parsedTags,
                ...(req.file?.buffer ? { videoBuffer: req.file.buffer, contentType: req.file.mimetype } : {}),
            };

            const result = await publishPost(postPayload);

            await Post.create({
                userId: req.user._id,
                platform: "youtube",
                platforms: ["youtube"],
                postType: postPayload.isShort ? "SHORT" : "VIDEO",
                title: body.title || null,
                contentText: postPayload.contentText || body.title || "YouTube Video",
                mediaUrls: postPayload.mediaUrl ? [postPayload.mediaUrl] : [],
                linkUrl: result?.url || null,
                status: "published",
                platformPostId: result?.id || null,
                publishedAt: new Date(),
            }).catch(() => {});

            res.json({ success: true, platform: "youtube", postId: result?.id, url: result?.url, result });
        } catch (err) {
            res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
        }
    }
);

export default router;
