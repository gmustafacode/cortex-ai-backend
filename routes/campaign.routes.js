import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import Campaign from "../models/campaign.model.js";
import ScheduledPost from "../models/scheduledPost.model.js";

const router = express.Router();
router.use(authMiddleware);

router.get("/", authorizePermissions(PERMISSIONS.content.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const campaigns = await Campaign.find({ workspaceOwnerId: ownerId }).sort({ createdAt: -1 }).lean();
        const ids = campaigns.map((c) => c._id);
        const counts = await ScheduledPost.aggregate([
            { $match: { campaignId: { $in: ids } } },
            { $group: { _id: { campaignId: "$campaignId", status: "$status" }, count: { $sum: 1 } } },
        ]);
        const statsMap = {};
        for (const row of counts) {
            const cid = String(row._id.campaignId);
            statsMap[cid] = statsMap[cid] || { total: 0, published: 0, scheduled: 0, failed: 0 };
            statsMap[cid].total += row.count;
            if (row._id.status === "published") statsMap[cid].published += row.count;
            if (["pending", "scheduled", "awaiting_approval"].includes(row._id.status)) statsMap[cid].scheduled += row.count;
            if (["failed", "needs_action"].includes(row._id.status)) statsMap[cid].failed += row.count;
        }
        res.json({
            success: true,
            campaigns: campaigns.map((c) => ({ ...c, stats: statsMap[String(c._id)] || { total: 0, published: 0, scheduled: 0, failed: 0 } })),
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/", authorizePermissions(PERMISSIONS.content.create), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        if (!req.body.name?.trim()) return res.status(400).json({ success: false, message: "Campaign name is required." });
        const campaign = await Campaign.create({
            ...req.body,
            userId: req.user._id,
            workspaceOwnerId: ownerId,
            name: req.body.name.trim(),
        });
        res.status(201).json({ success: true, campaign });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.put("/:id", authorizePermissions(PERMISSIONS.content.update), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const { userId, workspaceOwnerId, ...updates } = req.body;
        const campaign = await Campaign.findOneAndUpdate(
            { _id: req.params.id, workspaceOwnerId: ownerId },
            { $set: updates },
            { new: true }
        );
        if (!campaign) return res.status(404).json({ success: false, message: "Campaign not found." });
        res.json({ success: true, campaign });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.delete("/:id", authorizePermissions(PERMISSIONS.content.delete), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const deleted = await Campaign.findOneAndDelete({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!deleted) return res.status(404).json({ success: false, message: "Campaign not found." });
        res.json({ success: true, message: "Campaign deleted." });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
