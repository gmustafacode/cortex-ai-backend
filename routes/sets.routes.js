import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import PostSet from "../models/postSet.model.js";
import Signature from "../models/signature.model.js";

const router = express.Router();
router.use(authMiddleware);

// ─── Content Sets (Evergreen Collections) ───────────────────────────────────
router.get("/sets", authorizePermissions(PERMISSIONS.content.read), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const sets = await PostSet.find({ workspaceOwnerId: ownerId }).sort({ createdAt: -1 }).lean();
    res.json({ success: true, sets });
});

router.post("/sets", authorizePermissions(PERMISSIONS.content.create), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    if (!req.body?.name?.trim()) return res.status(400).json({ success: false, message: "Set name is required." });
    const set = await PostSet.create({
        workspaceOwnerId: ownerId,
        userId: String(req.user._id),
        name: req.body.name.trim(),
        description: req.body.description || "",
        content: req.body.content || "",
        tags: Array.isArray(req.body.tags) ? req.body.tags : [],
        mediaUrls: Array.isArray(req.body.mediaUrls) ? req.body.mediaUrls : [],
        platforms: Array.isArray(req.body.platforms) ? req.body.platforms : [],
        isEvergreen: req.body.isEvergreen !== false,
    });
    res.status(201).json({ success: true, set });
});

router.put("/sets/:id", authorizePermissions(PERMISSIONS.content.update), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const set = await PostSet.findOneAndUpdate(
        { _id: req.params.id, workspaceOwnerId: ownerId },
        { $set: req.body },
        { new: true }
    );
    if (!set) return res.status(404).json({ success: false, message: "Set not found." });
    res.json({ success: true, set });
});

router.delete("/sets/:id", authorizePermissions(PERMISSIONS.content.delete), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const del = await PostSet.deleteOne({ _id: req.params.id, workspaceOwnerId: ownerId });
    if (!del.deletedCount) return res.status(404).json({ success: false, message: "Set not found." });
    res.json({ success: true });
});

// ─── Post Signatures ────────────────────────────────────────────────────────
router.get("/signatures", authorizePermissions(PERMISSIONS.content.read), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const signatures = await Signature.find({ workspaceOwnerId: ownerId }).sort({ createdAt: -1 }).lean();
    res.json({ success: true, signatures });
});

router.get("/signatures/default", authorizePermissions(PERMISSIONS.content.read), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const signature = await Signature.findOne({ workspaceOwnerId: ownerId, isDefault: true }).lean();
    res.json({ success: true, signature: signature || null });
});

router.post("/signatures", authorizePermissions(PERMISSIONS.content.create), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    if (!req.body?.name?.trim() || !req.body?.content?.trim()) {
        return res.status(400).json({ success: false, message: "Signature name and content are required." });
    }
    if (req.body.isDefault) {
        await Signature.updateMany({ workspaceOwnerId: ownerId }, { $set: { isDefault: false } });
    }
    const signature = await Signature.create({
        workspaceOwnerId: ownerId,
        userId: String(req.user._id),
        name: req.body.name.trim(),
        content: req.body.content,
        autoAdd: Boolean(req.body.autoAdd),
        isDefault: Boolean(req.body.isDefault),
        platforms: Array.isArray(req.body.platforms) ? req.body.platforms : [],
    });
    res.status(201).json({ success: true, signature });
});

router.put("/signatures/:id", authorizePermissions(PERMISSIONS.content.update), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    if (req.body?.isDefault) {
        await Signature.updateMany({ workspaceOwnerId: ownerId }, { $set: { isDefault: false } });
    }
    const signature = await Signature.findOneAndUpdate(
        { _id: req.params.id, workspaceOwnerId: ownerId },
        { $set: req.body },
        { new: true }
    );
    if (!signature) return res.status(404).json({ success: false, message: "Signature not found." });
    res.json({ success: true, signature });
});

router.delete("/signatures/:id", authorizePermissions(PERMISSIONS.content.delete), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const del = await Signature.deleteOne({ _id: req.params.id, workspaceOwnerId: ownerId });
    if (!del.deletedCount) return res.status(404).json({ success: false, message: "Signature not found." });
    res.json({ success: true });
});

export default router;
