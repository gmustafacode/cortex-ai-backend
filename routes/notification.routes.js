import express from "express";
import authMiddleware from "../middleware/auth.js";
import { resolveWorkspaceOwnerId } from "../lib/rbac.js";
import Notification, { NOTIFICATION_CATEGORIES, NOTIFICATION_TYPES } from "../models/notification.model.js";
import NotificationPreference from "../models/notificationPreference.model.js";

const router = express.Router();
router.use(authMiddleware);

router.get("/preferences", async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const pref = await NotificationPreference.findOneAndUpdate(
            { userId: req.user._id },
            {
                $setOnInsert: {
                    userId: req.user._id,
                    workspaceOwnerId: ownerId,
                    inAppEnabled: true,
                    emailEnabled: true,
                    mutedCategories: [],
                    budgetAlertThresholdPercent: 85,
                    digestFrequency: "realtime",
                },
            },
            { upsert: true, new: true }
        ).lean();
        res.json({
            success: true,
            preferences: pref,
            availableCategories: NOTIFICATION_CATEGORIES,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.put("/preferences", async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const validCats = new Set(NOTIFICATION_CATEGORIES);
        const updates = {};
        if (typeof req.body?.inAppEnabled === "boolean") updates.inAppEnabled = req.body.inAppEnabled;
        if (typeof req.body?.emailEnabled === "boolean") updates.emailEnabled = req.body.emailEnabled;
        if (Array.isArray(req.body?.mutedCategories)) {
            updates.mutedCategories = req.body.mutedCategories.filter((c) => validCats.has(c));
        }
        if (typeof req.body?.budgetAlertThresholdPercent === "number") {
            updates.budgetAlertThresholdPercent = Math.min(100, Math.max(10, req.body.budgetAlertThresholdPercent));
        }
        if (["realtime", "daily", "weekly"].includes(req.body?.digestFrequency)) {
            updates.digestFrequency = req.body.digestFrequency;
        }

        const pref = await NotificationPreference.findOneAndUpdate(
            { userId: req.user._id },
            { $set: updates, $setOnInsert: { userId: req.user._id, workspaceOwnerId: ownerId } },
            { upsert: true, new: true }
        ).lean();

        res.json({ success: true, preferences: pref });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/", async (req, res) => {
    try {
        const filter = { userId: req.user._id };
        if (req.query.unreadOnly === "true") filter.read = false;
        if (req.query.category && req.query.category !== "all") filter.category = String(req.query.category);
        if (req.query.type && req.query.type !== "all") filter.type = String(req.query.type);
        if (req.query.severity && req.query.severity !== "all") filter.severity = String(req.query.severity);
        if (req.query.search) {
            const q = String(req.query.search).trim();
            filter.$or = [
                { title: { $regex: q, $options: "i" } },
                { message: { $regex: q, $options: "i" } },
            ];
        }

        const page = Math.max(1, Number(req.query.page) || 1);
        const limit = Math.min(100, Number(req.query.limit) || 50);

        const [notifications, total, unreadCount, catAgg] = await Promise.all([
            Notification.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
            Notification.countDocuments(filter),
            Notification.countDocuments({ userId: req.user._id, read: false }),
            Notification.aggregate([
                { $match: { userId: req.user._id, read: false } },
                { $group: { _id: "$category", count: { $sum: 1 } } },
            ]),
        ]);

        const categoryCounts = Object.fromEntries(catAgg.map((r) => [r._id || "system", r.count]));
        res.json({
            success: true,
            notifications,
            unreadCount,
            categoryCounts,
            categories: NOTIFICATION_CATEGORIES,
            types: NOTIFICATION_TYPES,
            pagination: { page, limit, total },
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/read-all", async (req, res) => {
    try {
        const filter = { userId: req.user._id, read: false };
        if (req.body?.category && req.body.category !== "all") {
            filter.category = String(req.body.category);
        }
        await Notification.updateMany(filter, { $set: { read: true, readAt: new Date() } });
        res.json({ success: true, message: "Notifications marked as read." });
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

router.delete("/:id", async (req, res) => {
    try {
        const deleted = await Notification.findOneAndDelete({ _id: req.params.id, userId: req.user._id });
        if (!deleted) return res.status(404).json({ success: false, message: "Notification not found." });
        res.json({ success: true, deletedId: req.params.id });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
