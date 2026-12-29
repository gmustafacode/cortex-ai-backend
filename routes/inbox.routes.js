import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import CommentThread from "../models/commentThread.model.js";
import SavedReply from "../models/savedReply.model.js";
import { generateCompletion } from "../services/aiProvider.service.js";

const router = express.Router();
router.use(authMiddleware);

// Saved Replies CRUD
router.get("/saved-replies", authorizePermissions(PERMISSIONS.content.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const replies = await SavedReply.find({ workspaceOwnerId: ownerId }).sort({ updatedAt: -1 }).lean();
        res.json({ success: true, replies });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/saved-replies", authorizePermissions(PERMISSIONS.content.create), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const title = String(req.body.title || "").trim();
        const body = String(req.body.body || "").trim();
        if (!title || !body) return res.status(400).json({ success: false, message: "title and body are required." });
        const reply = await SavedReply.create({
            userId: req.user._id,
            workspaceOwnerId: ownerId,
            title,
            body,
            shortcut: req.body.shortcut ? String(req.body.shortcut).trim() : null,
            category: String(req.body.category || "general").trim(),
        });
        res.status(201).json({ success: true, reply });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.delete("/saved-replies/:id", authorizePermissions(PERMISSIONS.content.delete), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const deleted = await SavedReply.findOneAndDelete({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!deleted) return res.status(404).json({ success: false, message: "Saved reply not found." });
        res.json({ success: true, message: "Saved reply deleted." });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Threads
router.get("/", authorizePermissions(PERMISSIONS.content.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const filter = { workspaceOwnerId: ownerId };
        if (req.query.status) filter.status = String(req.query.status);
        if (req.query.platform) filter.platform = String(req.query.platform).toLowerCase();
        if (req.query.assignedTo) filter.assignedTo = String(req.query.assignedTo);
        const threads = await CommentThread.find(filter)
            .populate("assignedTo", "name email")
            .sort({ receivedAt: -1 })
            .limit(100)
            .lean();
        res.json({ success: true, threads });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/:id/status", authorizePermissions(PERMISSIONS.content.update), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const { status } = req.body;
        if (!["unread", "read", "replied", "archived"].includes(status)) {
            return res.status(400).json({ success: false, message: "Invalid status." });
        }
        const thread = await CommentThread.findOneAndUpdate(
            { _id: req.params.id, workspaceOwnerId: ownerId },
            { $set: { status } },
            { new: true }
        );
        if (!thread) return res.status(404).json({ success: false, message: "Thread not found." });
        res.json({ success: true, thread });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/:id/assign", authorizePermissions(PERMISSIONS.content.update), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const assignedTo = req.body.assignedTo || null;
        const thread = await CommentThread.findOneAndUpdate(
            { _id: req.params.id, workspaceOwnerId: ownerId },
            { $set: { assignedTo } },
            { new: true }
        ).populate("assignedTo", "name email");
        if (!thread) return res.status(404).json({ success: false, message: "Thread not found." });
        res.json({ success: true, thread });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/:id/reply", authorizePermissions(PERMISSIONS.content.create), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const message = String(req.body.message || "").trim();
        if (!message) return res.status(400).json({ success: false, message: "Reply message is required." });

        const thread = await CommentThread.findOneAndUpdate(
            { _id: req.params.id, workspaceOwnerId: ownerId },
            {
                $push: { replies: { authorName: req.user.name || "Team", message } },
                $set: { status: "replied" },
            },
            { new: true }
        );
        if (!thread) return res.status(404).json({ success: false, message: "Thread not found." });
        res.json({
            success: true,
            thread,
            note: "Reply saved in Cortex AI inbox. Outbound platform sync depends on provider comment-reply API permissions.",
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/:id/suggest-reply", authorizePermissions(PERMISSIONS.content.create), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const thread = await CommentThread.findOne({ _id: req.params.id, workspaceOwnerId: ownerId }).lean();
        if (!thread) return res.status(404).json({ success: false, message: "Thread not found." });

        const completion = await generateCompletion(
            [
                { role: "system", content: "Write a concise, helpful, brand-safe customer reply (max 2 sentences)." },
                { role: "user", content: `Platform: ${thread.platform}\nCustomer comment: ${thread.message}` },
            ],
            { workspaceOwnerId: ownerId, max_tokens: 180, temperature: 0.6 }
        );
        res.json({ success: true, suggestion: completion.content, provider: completion.provider, model: completion.modelUsed });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.post("/:id/analyze-sentiment", authorizePermissions(PERMISSIONS.content.create), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const thread = await CommentThread.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!thread) return res.status(404).json({ success: false, message: "Thread not found." });

        const completion = await generateCompletion(
            [
                { role: "system", content: 'Classify sentiment of the comment as JSON: {"sentiment":"positive|neutral|negative"}.' },
                { role: "user", content: thread.message },
            ],
            { workspaceOwnerId: ownerId, json: true, max_tokens: 60, temperature: 0.1 }
        );
        let sentiment = "neutral";
        try {
            const parsed = JSON.parse(completion.content);
            if (["positive", "neutral", "negative"].includes(parsed.sentiment)) sentiment = parsed.sentiment;
        } catch { /* fallback neutral */ }
        thread.sentiment = sentiment;
        await thread.save();
        res.json({ success: true, sentiment, thread });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

export default router;
