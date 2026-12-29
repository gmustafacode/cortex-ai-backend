import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import ContentTemplate from "../models/contentTemplate.model.js";

const router = express.Router();
router.use(authMiddleware);

router.get("/", authorizePermissions(PERMISSIONS.content.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const filter = { $or: [{ workspaceOwnerId: ownerId }, { isGlobal: true }] };
        if (req.query.category) filter.category = String(req.query.category);
        const templates = await ContentTemplate.find(filter).sort({ updatedAt: -1 }).lean();
        res.json({ success: true, templates });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/", authorizePermissions(PERMISSIONS.content.create), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        if (!req.body.name?.trim() || !req.body.promptTemplate?.trim()) {
            return res.status(400).json({ success: false, message: "name and promptTemplate are required." });
        }
        const template = await ContentTemplate.create({
            userId: req.user._id,
            workspaceOwnerId: ownerId,
            name: req.body.name.trim(),
            category: req.body.category || "post",
            platform: req.body.platform || "all",
            promptTemplate: req.body.promptTemplate.trim(),
            tone: req.body.tone || "Professional",
            variables: Array.isArray(req.body.variables) ? req.body.variables : [],
            isGlobal: false,
        });
        res.status(201).json({ success: true, template });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.delete("/:id", authorizePermissions(PERMISSIONS.content.delete), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const deleted = await ContentTemplate.findOneAndDelete({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!deleted) return res.status(404).json({ success: false, message: "Template not found." });
        res.json({ success: true, message: "Template deleted." });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
