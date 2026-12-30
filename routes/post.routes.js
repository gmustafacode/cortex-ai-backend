import crypto from "crypto";
import dns from "dns/promises";
import net from "net";
import axios from "axios";
import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import ScheduledPost from "../models/scheduledPost.model.js";
import Post from "../models/post.model.js";
import Tag from "../models/tag.model.js";
import ReviewLink from "../models/reviewLink.model.js";
import { getAllPlatformCapabilities } from "../integrations/registry.js";
import { hashToken } from "../utils/encryption.js";
import { envConfig } from "../config/env.js";
import { logAudit } from "../services/audit.service.js";
import { syncParentPostStatus } from "../services/scheduler.service.js";
import { releasePostCredit } from "../services/quota.service.js";
import { isValidTimeZone, parseScheduledDateTime } from "../utils/timezone.js";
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

const getSupportedPlatforms = () => new Set(getAllPlatformCapabilities().map((p) => p.platform));

function isPrivateIp(ip) {
    if (!net.isIP(ip)) return false;
    if (ip === "::1" || ip.startsWith("fc") || ip.startsWith("fd") || ip.startsWith("fe80")) return true;
    const parts = ip.split(".").map(Number);
    if (parts.length !== 4) return false;
    return (
        parts[0] === 10 ||
        parts[0] === 127 ||
        parts[0] === 0 ||
        (parts[0] === 169 && parts[1] === 254) ||
        (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
        (parts[0] === 192 && parts[1] === 168)
    );
}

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
        const supported = getSupportedPlatforms();
        for (let i = 0; i < items.length; i++) {
            const raw = items[i] || {};
            const platform = String(raw.platform || "").toLowerCase().trim();
            const contentText = String(raw.contentText || raw.content || "").trim();
            if (!supported.has(platform)) {
                errors.push({ row: i + 1, error: `Unsupported platform "${raw.platform}"` });
                continue;
            }
            if (!contentText) {
                errors.push({ row: i + 1, error: "contentText is required" });
                continue;
            }
            const tz = raw.timezone && isValidTimeZone(raw.timezone) ? String(raw.timezone).trim() : "UTC";
            let scheduledAt = new Date(Date.now() + 60 * 60 * 1000);
            if (raw.scheduledAt) {
                try {
                    scheduledAt = parseScheduledDateTime(raw.scheduledAt, tz).utcDate;
                } catch (e) {
                    errors.push({ row: i + 1, error: e.message });
                    continue;
                }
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
                timezone: tz,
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
        const post = await ScheduledPost.findOne({ _id: req.params.id, $or: [{ workspaceOwnerId: ownerId }, { userId: req.user._id }] });
        if (!post) return res.status(404).json({ success: false, message: "Scheduled post not found." });
        if (post.status === "published") return res.status(409).json({ success: false, message: "Published posts cannot be rescheduled." });
        const tz = req.body.timezone ? String(req.body.timezone).trim() : (post.timezone || "UTC");
        if (!isValidTimeZone(tz)) return res.status(400).json({ success: false, message: `Invalid timezone "${tz}".` });
        let newDate;
        try {
            newDate = parseScheduledDateTime(req.body.scheduledAt, tz).utcDate;
        } catch (tzErr) {
            return res.status(400).json({ success: false, message: tzErr.message });
        }
        post.scheduledAt = newDate;
        post.timezone = tz;
        post.nextRetryAt = null;
        if (post.status === "failed" || post.status === "cancelled" || post.status === "needs_action" || post.status === "retrying") {
            post.status = post.isAiGenerated && post.approvalStatus !== "approved" ? "awaiting_approval" : "scheduled";
        }
        post.publishLogs.push({ event: "rescheduled", detail: `Moved to ${newDate.toISOString()} (${tz})` });
        await post.save();
        if (post.postId) await syncParentPostStatus(post.postId);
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
        if (post.postId) {
            await syncParentPostStatus(post.postId);
        } else {
            await releasePostCredit({
                workspaceOwnerId: ownerId,
                jobId: String(post._id),
                reason: "Cancelled before publication",
            }).catch(() => {});
        }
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

// Tags CRUD (Postiz campaign tags)
router.get("/tags", authMiddleware, authorizePermissions(PERMISSIONS.content.read), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const tags = await Tag.find({ workspaceOwnerId: ownerId }).sort({ name: 1 }).lean();
    res.json({ success: true, tags });
});

router.post("/tags", authMiddleware, authorizePermissions(PERMISSIONS.content.create), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const name = String(req.body?.name || "").trim();
        const color = String(req.body?.color || "#612bd3").trim();
        if (!name) return res.status(400).json({ success: false, message: "Tag name is required." });
        const tag = await Tag.findOneAndUpdate(
            { workspaceOwnerId: ownerId, name },
            { $setOnInsert: { workspaceOwnerId: ownerId, userId: String(req.user._id), name }, $set: { color } },
            { upsert: true, new: true }
        );
        res.status(201).json({ success: true, tag });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.delete("/tags/:id", authMiddleware, authorizePermissions(PERMISSIONS.content.delete), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    await Tag.deleteOne({ _id: req.params.id, workspaceOwnerId: ownerId });
    res.json({ success: true });
});

// Safe SSRF-protected OpenGraph link preview
router.post("/link-preview", authMiddleware, authorizePermissions(PERMISSIONS.content.read), async (req, res) => {
    try {
        const rawUrl = String(req.body?.url || "").trim();
        const parsed = new URL(rawUrl);
        if (!["http:", "https:"].includes(parsed.protocol)) {
            return res.status(400).json({ success: false, message: "Only http/https URLs allowed." });
        }
        if (parsed.hostname === "localhost" || isPrivateIp(parsed.hostname)) {
            return res.status(403).json({ success: false, message: "Private network addresses blocked." });
        }
        const resolved = await dns.lookup(parsed.hostname).catch(() => null);
        if (!resolved || isPrivateIp(resolved.address)) {
            return res.status(403).json({ success: false, message: "Private/unresolvable host blocked." });
        }
        const htmlRes = await axios.get(parsed.toString(), { timeout: 6000, maxRedirects: 2, responseType: "text" });
        const html = String(htmlRes.data || "").slice(0, 120000);
        const pickMeta = (prop) => {
            const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`, "i"));
            return m ? m[1].trim() : "";
        };
        const titleTag = html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]?.trim() || "";
        res.json({
            success: true,
            preview: {
                url: parsed.toString(),
                title: pickMeta("og:title") || pickMeta("twitter:title") || titleTag || parsed.hostname,
                description: pickMeta("og:description") || pickMeta("description") || "",
                image: pickMeta("og:image") || pickMeta("twitter:image") || null,
            },
        });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

// Edit & Duplicate post endpoints
router.put("/:id", authMiddleware, authorizePermissions(PERMISSIONS.content.update), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const patch = {};
        for (const k of ["contentText", "content", "title", "description", "postType", "tags", "mediaUrl", "mediaUrls", "linkUrl", "privacyStatus", "channelSettings", "scheduledAt", "scheduledFor", "timezone", "isShort", "categoryId", "playlistId", "selfDeclaredMadeForKids"]) {
            if (req.body?.[k] !== undefined) patch[k] = req.body[k];
        }
        if (patch.contentText && !patch.content) patch.content = patch.contentText;
        if (patch.content && !patch.contentText) patch.contentText = patch.content;
        if (patch.timezone !== undefined && !isValidTimeZone(patch.timezone)) {
            return res.status(400).json({ success: false, message: `Invalid timezone "${patch.timezone}".` });
        }
        if (patch.scheduledFor && !patch.scheduledAt) patch.scheduledAt = patch.scheduledFor;
        if (patch.scheduledAt) {
            try {
                patch.scheduledAt = parseScheduledDateTime(patch.scheduledAt, patch.timezone || "UTC").utcDate;
            } catch (tzErr) {
                return res.status(400).json({ success: false, message: tzErr.message });
            }
        }

        const sp = await ScheduledPost.findOneAndUpdate(
            { _id: req.params.id, $or: [{ workspaceOwnerId: ownerId }, { userId: req.user._id }] },
            { $set: patch },
            { new: true }
        );
        if (sp) return res.json({ success: true, post: sp });

        const post = await Post.findOneAndUpdate(
            { _id: req.params.id, userId: req.user._id },
            { $set: patch },
            { new: true }
        );
        if (!post) return res.status(404).json({ success: false, message: "Post not found." });
        res.json({ success: true, post });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/:id/duplicate", authMiddleware, authorizePermissions(PERMISSIONS.content.create), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const origSp = await ScheduledPost.findOne({ _id: req.params.id, $or: [{ workspaceOwnerId: ownerId }, { userId: req.user._id }] }).lean();
        if (origSp) {
            const { _id, createdAt, updatedAt, externalPostId, publishedAt, publishLogs, idempotencyKey, ...rest } = origSp;
            const copy = await ScheduledPost.create({
                ...rest,
                status: "draft",
                approvalStatus: rest.isAiGenerated ? "pending" : "approved",
                scheduledAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
                publishLogs: [{ event: "duplicated", detail: `Duplicated from ${_id}` }],
            });
            return res.status(201).json({ success: true, post: copy });
        }
        const origPost = await Post.findOne({ _id: req.params.id, userId: req.user._id }).lean();
        if (!origPost) return res.status(404).json({ success: false, message: "Post not found." });
        const { _id, createdAt, updatedAt, platformPostId, ...restPost } = origPost;
        const copy = await Post.create({ ...restPost, status: "draft" });
        res.status(201).json({ success: true, post: copy });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Post-level operations
router.post("/:id/publish", authMiddleware, authorizePermissions(PERMISSIONS.content.publish), publishPostNow);
router.post("/scheduled/:id/retry", authMiddleware, authorizePermissions(PERMISSIONS.content.schedule), retryScheduledPost);
router.post("/:id/retry", authMiddleware, authorizePermissions(PERMISSIONS.content.schedule), retryScheduledPost);
router.delete("/:id", authMiddleware, authorizePermissions(PERMISSIONS.content.delete), deletePost);

export default router;
