import express from "express";
import authMiddleware from "../middleware/auth.js";
import Notification from "../models/notification.model.js";

const router = express.Router();
router.use(authMiddleware);

router.get("/", async (req, res) => {
    try {
        const filter = { userId: req.user._id };
        if (req.query.unreadOnly === "true") filter.read = false;
        const [notifications, unreadCount] = await Promise.all([
            Notification.find(filter).sort({ createdAt: -1 }).limit(50).lean(),
            Notification.countDocuments({ userId: req.user._id, read: false }),
        ]);
        res.json({ success: true, notifications, unreadCount });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/read-all", async (req, res) => {
    try {
        await Notification.updateMany({ userId: req.user._id, read: false }, { $set: { read: true, readAt: new Date() } });
        res.json({ success: true, message: "All notifications marked as read." });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/:id/read", async (req, res) => {
    try {
        const notification = await Notification.findOneAndUpdate(
            { _id: req.params.id, userId: req.user._id },
            { $set: { read: true, readAt: new Date() } },
            { new: true }
        );
        if (!notification) return res.status(404).json({ success: false, message: "Notification not found." });
        res.json({ success: true, notification });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
