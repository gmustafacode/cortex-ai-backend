import express from "express";
import multer from "multer";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { verifyPlatformAccess } from "../middleware/platformAccess.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import { buildOAuthHandlers } from "../controllers/adapterOAuth.controller.js";
import { publishPost } from "../services/posting.service.js";
import { reservePostCredit, commitPostCredit, releasePostCredit } from "../services/quota.service.js";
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

const ALLOWED_IMAGE_MIMES = new Set([
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/gif",
]);

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 1024 * 1024 * 50 },
    fileFilter: (_req, file, cb) => {
        if (file.fieldname === "thumbnail") {
            if (!ALLOWED_IMAGE_MIMES.has(file.mimetype)) {
                return cb(new Error(`Unsupported thumbnail type: ${file.mimetype}`));
            }
            return cb(null, true);
        }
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
    upload.fields([
        { name: "video", maxCount: 1 },
        { name: "thumbnail", maxCount: 1 },
    ]),
    async (req, res) => {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const jobId = `ytdirect:${ownerId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
        const quota = await reservePostCredit({ workspaceOwnerId: ownerId, userId: req.user._id, jobId, destinationCount: 1, source: "composer" });
        if (!quota.allowed) {
            return res.status(402).json({
                success: false,
                code: "QUOTA_EXCEEDED",
                window: quota.window,
                message: `Publishing limit reached (${quota.window || "monthly"}: ${quota.used}/${quota.limit}).`,
            });
        }
        try {
            const body = req.body || {};
            const parsedTags = Array.isArray(body.tags)
                ? body.tags
                : typeof body.tags === "string"
                    ? body.tags.split(",").map((t) => t.trim()).filter(Boolean)
                    : [];

            const videoFile = req.files?.video?.[0] || req.file || null;
            const thumbnailFile = req.files?.thumbnail?.[0] || null;

            const postPayload = {
                ...body,
                userId: req.user._id,
                platform: "youtube",
                postType: body.postType || (body.isShort === "true" || body.isShort === true ? "SHORT" : "VIDEO"),
                isShort: body.isShort === "true" || body.isShort === true || String(body.postType || "").toUpperCase() === "SHORT",
                contentText: body.contentText || body.description || body.content || body.title || "",
                mediaUrl: body.mediaUrl || body.videoUrl || null,
                thumbnailUrl: body.thumbnailUrl || null,
                tags: parsedTags,
                ...(videoFile?.buffer ? { videoBuffer: videoFile.buffer, contentType: videoFile.mimetype } : {}),
                ...(thumbnailFile?.buffer ? { thumbnailBuffer: thumbnailFile.buffer, thumbnailContentType: thumbnailFile.mimetype } : {}),
            };

            const result = await publishPost(postPayload);
            await commitPostCredit({ workspaceOwnerId: ownerId, jobId, destinationCount: 1, publishedCount: 1 });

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
            await releasePostCredit({ workspaceOwnerId: ownerId, jobId, reason: err.message }).catch(() => {});
            res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
        }
    }
);

export default router;
