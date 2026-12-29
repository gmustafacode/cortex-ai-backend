import crypto from "crypto";
import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import ScheduledPost from "../models/scheduledPost.model.js";
import ReviewLink from "../models/reviewLink.model.js";
import { hashToken } from "../utils/encryption.js";
import { envConfig } from "../config/env.js";
import { logAudit } from "../services/audit.service.js";
import {
    createPost,
    getPosts,
    getScheduledPosts,
    retryScheduledPost,
    deletePost,
    getContentQueue,
    approveContentQueue,
    rejectContentQueue,
    fetchExternalContent,
    publishPostNow,
} from "../controllers/post.controller.js";

const router = express.Router();

const SUPPORTED_PLATFORMS = new Set(["facebook", "instagram", "linkedin", "x", "tiktok", "youtube", "threads"]);

router.post("/", authMiddleware, authorizePermissions(PERMISSIONS.content.create), createPost);
router.get("/", authMiddleware, authorizePermissions(PERMISSIONS.content.read), getPosts);
router.get("/scheduled", authMiddleware, authorizePermissions(PERMISSIONS.content.read), getScheduledPosts);

// Bulk CSV / JSON import — always enters awaiting_approval for human sign-off
router.post("/bulk-import", authMiddleware, authorizePermissions(PERMISSIONS.content.create), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const items = Array.isArray(req.body.posts) ? req.body.posts : [];
        if (items.length === 0) return res.status(400).json({ success: false, message: "posts array is required." });
        if (items.length > 200) return res.status(400).json({ success: false, message: "Maximum 200 posts per bulk import." });

        const created = [];
        const errors = [];
        for (let i = 0; i < items.length; i++) {
            const raw = items[i] || {};
            const platform = String(raw.platform || "").toLowerCase().trim();
            const contentText = String(raw.contentText || raw.content || "").trim();
            if (!SUPPORTED_PLATFORMS.has(platform)) {
                errors.push({ row: i + 1, error: `Unsupported platform "${raw.platform}"` });
                continue;
            }
            if (!contentText) {
                errors.push({ row: i + 1, error: "contentText is required" });
                continue;
            }
            const scheduledAt = raw.scheduledAt ? new Date(raw.scheduledAt) : new Date(Date.now() + 60 * 60 * 1000);
            if (Number.isNaN(scheduledAt.getTime())) {
                errors.push({ row: i + 1, error: `Invalid scheduledAt "${raw.scheduledAt}"` });
                continue;
            }
            const doc = await ScheduledPost.create({
                userId: req.user._id,
                workspaceOwnerId: ownerId,
                platform,
                postType: String(raw.postType || "TEXT").toUpperCase(),
                contentText,
                mediaUrl: raw.mediaUrl || null,
                linkUrl: raw.linkUrl || null,
                title: raw.title || null,
                scheduledAt,
                timezone: raw.timezone || "UTC",
                status: "awaiting_approval",
                approvalStatus: "pending",
                isAiGenerated: Boolean(raw.isAiGenerated),
            });
            created.push(doc);
        }

        await logAudit({ req, action: "posts.bulk_import", resourceType: "scheduled_post", metadata: { imported: created.length, failed: errors.length } });
        res.status(201).json({ success: true, importedCount: created.length, failedCount: errors.length, errors, posts: created });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Export scheduled posts as CSV
router.get("/export", authMiddleware, authorizePermissions(PERMISSIONS.content.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const posts = await ScheduledPost.find({
            $or: [{ workspaceOwnerId: ownerId }, { userId: req.user._id }],
        }).sort({ scheduledAt: -1 }).limit(1000).lean();

        const esc = (v) => `"${String(v ?? "").replace(/"/g, '""').replace(/\r?\n/g, " ")}"`;
        const lines = [["id", "platform", "postType", "status", "approvalStatus", "scheduledAt", "publishedAt", "contentText", "mediaUrl"].join(",")];
        for (const p of posts) {
            lines.push([p._id, p.platform, p.postType, p.status, p.approvalStatus, p.scheduledAt || "", p.publishedAt || "", p.contentText, p.mediaUrl || ""].map(esc).join(","));
        }
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="cortex-ai-posts-${Date.now()}.csv"`);
        res.send(lines.join("\n"));
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Scheduled post lifecycle actions (approve, reschedule, cancel, client review link)
router.patch("/scheduled/:id/approve", authMiddleware, authorizePermissions(PERMISSIONS.content.approve), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const post = await ScheduledPost.findOne({ _id: req.params.id, $or: [{ workspaceOwnerId: ownerId }, { userId: req.user._id }] });
        if (!post) return res.status(404).json({ success: false, message: "Scheduled post not found." });
        post.approvalStatus = "approved";
        post.approvedBy = req.user._id;
        post.approvedAt = new Date();
        if (post.status === "awaiting_approval" || post.status === "draft") {
            post.status = post.scheduledAt && new Date(post.scheduledAt) > new Date() ? "scheduled" : "pending";
        }
        post.publishLogs.push({ event: "approved", detail: `Approved by ${req.user.email || req.user._id}` });
        await post.save();
        await logAudit({ req, action: "post.approve", resourceType: "scheduled_post", resourceId: post._id });
        res.json({ success: true, post });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/scheduled/:id/reschedule", authMiddleware, authorizePermissions(PERMISSIONS.content.schedule), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const newDate = new Date(req.body.scheduledAt);
        if (Number.isNaN(newDate.getTime())) return res.status(400).json({ success: false, message: "Valid scheduledAt date required." });
        const post = await ScheduledPost.findOne({ _id: req.params.id, $or: [{ workspaceOwnerId: ownerId }, { userId: req.user._id }] });
        if (!post) return res.status(404).json({ success: false, message: "Scheduled post not found." });
        post.scheduledAt = newDate;
        if (req.body.timezone) post.timezone = String(req.body.timezone);
        if (post.status === "failed" || post.status === "cancelled" || post.status === "needs_action") {
            post.status = post.isAiGenerated && post.approvalStatus !== "approved" ? "awaiting_approval" : "scheduled";
        }
        post.publishLogs.push({ event: "rescheduled", detail: `Moved to ${newDate.toISOString()}` });
        await post.save();
        res.json({ success: true, post });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/scheduled/:id/cancel", authMiddleware, authorizePermissions(PERMISSIONS.content.schedule), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const post = await ScheduledPost.findOne({ _id: req.params.id, $or: [{ workspaceOwnerId: ownerId }, { userId: req.user._id }] });
        if (!post) return res.status(404).json({ success: false, message: "Scheduled post not found." });
        if (post.status === "published") return res.status(400).json({ success: false, message: "Published posts cannot be cancelled." });
        post.status = "cancelled";
        post.publishLogs.push({ event: "cancelled", detail: `Cancelled by ${req.user.email || req.user._id}` });
        await post.save();
        res.json({ success: true, post });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/:id/review-link", authMiddleware, authorizePermissions(PERMISSIONS.content.approve), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const post = await ScheduledPost.findOne({ _id: req.params.id, $or: [{ workspaceOwnerId: ownerId }, { userId: req.user._id }] });
        if (!post) return res.status(404).json({ success: false, message: "Scheduled post not found." });
        const rawToken = crypto.randomBytes(24).toString("hex");
        const ttlHours = Math.min(336, Math.max(1, Number(req.body.expiresInHours) || 72));
        const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);
        await ReviewLink.create({
            tokenHash: hashToken(rawToken),
            workspaceOwnerId: ownerId,
            createdBy: req.user._id,
            scheduledPostId: post._id,
            expiresAt,
        });
        res.status(201).json({
            success: true,
            reviewUrl: `${envConfig.frontendUrl}/review/${rawToken}`,
            expiresAt,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Queue
router.get("/queue", authMiddleware, authorizePermissions(PERMISSIONS.content.read), getContentQueue);
router.post("/queue/fetch", authMiddleware, authorizePermissions(PERMISSIONS.content.create), fetchExternalContent);
router.post("/queue/:id/approve", authMiddleware, authorizePermissions(PERMISSIONS.content.approve), approveContentQueue);
router.put("/queue/:id/approve", authMiddleware, authorizePermissions(PERMISSIONS.content.approve), approveContentQueue);
router.post("/queue/:id/reject", authMiddleware, authorizePermissions(PERMISSIONS.content.reject), rejectContentQueue);
router.put("/queue/:id/reject", authMiddleware, authorizePermissions(PERMISSIONS.content.reject), rejectContentQueue);

// Post-level operations
router.post("/:id/publish", authMiddleware, authorizePermissions(PERMISSIONS.content.publish), publishPostNow);
router.post("/scheduled/:id/retry", authMiddleware, authorizePermissions(PERMISSIONS.content.schedule), retryScheduledPost);
router.post("/:id/retry", authMiddleware, authorizePermissions(PERMISSIONS.content.schedule), retryScheduledPost);
router.delete("/:id", authMiddleware, authorizePermissions(PERMISSIONS.content.delete), deletePost);

export default router;
