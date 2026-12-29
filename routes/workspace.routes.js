import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import Workspace from "../models/workspace.model.js";
import { logAudit } from "../services/audit.service.js";

const router = express.Router();
router.use(authMiddleware);

router.get("/", authorizePermissions(PERMISSIONS.settings.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const workspace = await Workspace.findOneAndUpdate(
            { ownerId },
            { $setOnInsert: { ownerId, name: req.user.workspace?.name || `${req.user.name}'s Workspace` } },
            { upsert: true, new: true }
        );
        res.json({ success: true, workspace });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.put("/", authorizePermissions(PERMISSIONS.settings.update), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const allowed = {};
        if (typeof req.body.name === "string" && req.body.name.trim()) allowed.name = req.body.name.trim();
        if (typeof req.body.timezone === "string") allowed.timezone = req.body.timezone;
        if (req.body.settings && typeof req.body.settings === "object") {
            allowed.settings = {
                requireApprovalForAI: true, // Always enforced by policy
                defaultHashtags: Array.isArray(req.body.settings.defaultHashtags) ? req.body.settings.defaultHashtags : [],
                brandVoice: req.body.settings.brandVoice || null,
                notificationsEnabled: req.body.settings.notificationsEnabled !== false,
            };
        }
        const workspace = await Workspace.findOneAndUpdate(
            { ownerId },
            { $set: allowed },
            { upsert: true, new: true }
        );
        await logAudit({ req, action: "workspace.update", resourceType: "workspace", resourceId: workspace._id });
        res.json({ success: true, workspace });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
