import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizeRoles } from "../middleware/rbac.js";
import { ROLES } from "../lib/rbac.js";
import Announcement from "../models/announcement.model.js";

const router = express.Router();

router.get("/", async (_req, res) => {
    const announcements = await Announcement.find({ isActive: true }).sort({ createdAt: -1 }).limit(5).lean();
    res.json({ success: true, announcements });
});

router.post("/", authMiddleware, authorizeRoles(ROLES.SUPER_ADMIN), async (req, res) => {
    const { title, message, type, linkUrl } = req.body || {};
    if (!title?.trim() || !message?.trim()) {
        return res.status(400).json({ success: false, message: "Title and message are required." });
    }
    const announcement = await Announcement.create({
        title: title.trim(),
        message: message.trim(),
        type: ["info", "warning", "success", "release"].includes(type) ? type : "info",
        linkUrl: linkUrl || null,
        createdBy: String(req.user._id),
    });
    res.status(201).json({ success: true, announcement });
});

router.delete("/:id", authMiddleware, authorizeRoles(ROLES.SUPER_ADMIN), async (req, res) => {
    await Announcement.deleteOne({ _id: req.params.id });
    res.json({ success: true });
});

export default router;
