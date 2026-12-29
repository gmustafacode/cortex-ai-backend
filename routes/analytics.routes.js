import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import ScheduledPost from "../models/scheduledPost.model.js";
import Post from "../models/post.model.js";
import {
    getAnalyticsOverview,
    getFacebookAnalyticsData,
    getAIAnalyticsInsights,
    exportAnalyticsPDF,
} from "../controllers/analytics.controller.js";

const router = express.Router();

router.get("/", authMiddleware, authorizePermissions(PERMISSIONS.analytics.read), getAnalyticsOverview);
router.get("/overview", authMiddleware, authorizePermissions(PERMISSIONS.analytics.read), getAnalyticsOverview);
router.get("/facebook", authMiddleware, authorizePermissions(PERMISSIONS.analytics.read), getFacebookAnalyticsData);
router.get("/insights", authMiddleware, authorizePermissions(PERMISSIONS.analytics.read), getAIAnalyticsInsights);
router.get("/export/pdf", authMiddleware, authorizePermissions(PERMISSIONS.analytics.export), exportAnalyticsPDF);

// Real best-time-to-post analysis computed strictly from workspace publish history
router.get("/best-times", authMiddleware, authorizePermissions(PERMISSIONS.analytics.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
        const published = await ScheduledPost.find({
            $or: [{ workspaceOwnerId: ownerId }, { userId: req.user._id }],
            status: "published",
            publishedAt: { $ne: null },
        }).select("platform publishedAt").lean();

        const counts = new Map();
        for (const p of published) {
            const d = new Date(p.publishedAt);
            const key = `${d.getUTCDay()}:${d.getUTCHours()}`;
            counts.set(key, (counts.get(key) || 0) + 1);
        }

        const heatmap = [];
        for (const [key, count] of counts.entries()) {
            const [dayIdx, hour] = key.split(":").map(Number);
            heatmap.push({ day: days[dayIdx], dayIndex: dayIdx, hourUTC: hour, count });
        }
        heatmap.sort((a, b) => b.count - a.count);

        res.json({
            success: true,
            sampleSize: published.length,
            topSlots: heatmap.slice(0, 10),
            heatmap,
            note: published.length === 0
                ? "Not enough published posts yet to calculate personalized windows."
                : "Calculated from your actual published post timestamps (UTC). External engagement weighting requires platform analytics scopes.",
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// CSV analytics export (real DB records only)
router.get("/export/csv", authMiddleware, authorizePermissions(PERMISSIONS.analytics.export), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const [posts, scheduled] = await Promise.all([
            Post.find({ userId: req.user._id }).sort({ createdAt: -1 }).limit(1000).lean(),
            ScheduledPost.find({ $or: [{ workspaceOwnerId: ownerId }, { userId: req.user._id }] }).sort({ createdAt: -1 }).limit(1000).lean(),
        ]);

        const esc = (v) => `"${String(v ?? "").replace(/"/g, '""').replace(/\r?\n/g, " ")}"`;
        const rows = [["Source", "Platform", "Status", "PostType", "ScheduledAt", "PublishedAt", "Content"]];
        for (const s of scheduled) {
            rows.push(["scheduled_post", s.platform, s.status, s.postType, s.scheduledAt || "", s.publishedAt || "", s.contentText]);
        }
        for (const p of posts) {
            rows.push(["post", (p.platforms || []).join("|"), p.status, p.postType || "", p.scheduledFor || "", p.publishedAt || "", p.content || p.contentText || ""]);
        }

        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="cortex-ai-analytics-${Date.now()}.csv"`);
        res.send(rows.map((r) => r.map(esc).join(",")).join("\n"));
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
