import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import Plug from "../models/plug.model.js";

const router = express.Router();
router.use(authMiddleware);

router.get("/", authorizePermissions(PERMISSIONS.automation.read), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const plugs = await Plug.find({ workspaceOwnerId: ownerId }).sort({ createdAt: -1 }).lean();
    res.json({ success: true, plugs });
});

router.post("/", authorizePermissions(PERMISSIONS.automation.create), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const { platform, name, plugType, triggerMetric, threshold, actionContent, keywords, delayMinutes, socialAccountId } = req.body || {};
    if (!platform || !name?.trim()) {
        return res.status(400).json({ success: false, message: "platform and name are required." });
    }
    const plug = await Plug.create({
        workspaceOwnerId: ownerId,
        userId: String(req.user._id),
        socialAccountId: socialAccountId || null,
        platform: String(platform).toLowerCase(),
        name: name.trim(),
        plugType: plugType || "auto_reply",
        triggerMetric: triggerMetric || "likes",
        threshold: Math.max(0, Number(threshold) || 0),
        actionContent: String(actionContent || ""),
        keywords: Array.isArray(keywords) ? keywords : [],
        delayMinutes: Math.max(0, Number(delayMinutes) || 0),
        isActive: true,
    });
    res.status(201).json({ success: true, plug });
});

router.patch("/:id", authorizePermissions(PERMISSIONS.automation.update), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const plug = await Plug.findOneAndUpdate(
        { _id: req.params.id, workspaceOwnerId: ownerId },
        { $set: req.body },
        { new: true }
    );
    if (!plug) return res.status(404).json({ success: false, message: "Plug not found." });
    res.json({ success: true, plug });
});

router.delete("/:id", authorizePermissions(PERMISSIONS.automation.delete), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const del = await Plug.deleteOne({ _id: req.params.id, workspaceOwnerId: ownerId });
    if (!del.deletedCount) return res.status(404).json({ success: false, message: "Plug not found." });
    res.json({ success: true });
});

export default router;
