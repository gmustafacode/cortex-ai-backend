import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import Competitor from "../models/competitor.model.js";

const router = express.Router();
router.use(authMiddleware);

router.get("/", authorizePermissions(PERMISSIONS.analytics.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const competitors = await Competitor.find({ workspaceOwnerId: ownerId }).sort({ updatedAt: -1 }).lean();
        res.json({ success: true, competitors });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/", authorizePermissions(PERMISSIONS.analytics.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const name = String(req.body.name || "").trim();
        const platform = String(req.body.platform || "").toLowerCase().trim();
        const handle = String(req.body.handle || "").trim();
        if (!name || !platform || !handle) {
            return res.status(400).json({ success: false, message: "name, platform, and handle are required." });
        }
        const profileUrl = req.body.profileUrl && /^https?:\/\//i.test(String(req.body.profileUrl))
            ? String(req.body.profileUrl).trim()
            : null;
        const snapshots = [];
        if (req.body.followers != null || req.body.avgEngagementRate != null || req.body.postsPerWeek != null) {
            snapshots.push({
                followers: req.body.followers != null ? Number(req.body.followers) : null,
                avgEngagementRate: req.body.avgEngagementRate != null ? Number(req.body.avgEngagementRate) : null,
                postsPerWeek: req.body.postsPerWeek != null ? Number(req.body.postsPerWeek) : null,
                source: "manual",
            });
        }
        const competitor = await Competitor.create({
            userId: req.user._id,
            workspaceOwnerId: ownerId,
            name,
            platform,
            handle,
            profileUrl,
            notes: String(req.body.notes || "").slice(0, 1000),
            snapshots,
        });
        res.status(201).json({ success: true, competitor });
    } catch (err) {
        if (err?.code === 11000) return res.status(409).json({ success: false, message: "Competitor already tracked on this platform." });
        res.status(400).json({ success: false, message: err.message });
    }
});

router.post("/:id/snapshots", authorizePermissions(PERMISSIONS.analytics.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const snapshot = {
            recordedAt: new Date(),
            followers: req.body.followers != null ? Number(req.body.followers) : null,
            avgEngagementRate: req.body.avgEngagementRate != null ? Number(req.body.avgEngagementRate) : null,
            postsPerWeek: req.body.postsPerWeek != null ? Number(req.body.postsPerWeek) : null,
            source: "manual",
        };
        const competitor = await Competitor.findOneAndUpdate(
            { _id: req.params.id, workspaceOwnerId: ownerId },
            { $push: { snapshots: snapshot } },
            { new: true }
        );
        if (!competitor) return res.status(404).json({ success: false, message: "Competitor not found." });
        res.status(201).json({ success: true, competitor });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.delete("/:id", authorizePermissions(PERMISSIONS.analytics.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const deleted = await Competitor.findOneAndDelete({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!deleted) return res.status(404).json({ success: false, message: "Competitor not found." });
        res.json({ success: true, message: "Competitor removed." });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
