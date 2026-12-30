import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizeRoles } from "../middleware/rbac.js";
import { ROLES } from "../lib/rbac.js";
import AdminConversation, { CONVERSATION_STATUSES } from "../models/adminConversation.model.js";
import AdminConversationMessage from "../models/adminConversationMessage.model.js";
import User from "../models/user.model.js";
import { createNotification } from "../services/notification.service.js";
import { logAudit } from "../services/audit.service.js";

const router = express.Router();
router.use(authMiddleware, authorizeRoles(ROLES.SUPER_ADMIN));

const sanitizeAttachments = (input) =>
    Array.isArray(input)
        ? input
              .filter((a) => a && typeof a.url === "string" && /^https?:\/\//i.test(a.url))
              .map((a) => ({
                  title: String(a.title || "Attachment").slice(0, 160),
                  url: a.url,
                  publicId: a.publicId || null,
                  mimeType: a.mimeType || null,
                  bytes: Number(a.bytes) || 0,
              }))
        : [];

router.get("/", async (req, res) => {
    try {
        const filter = {};
        if (req.query.topic && req.query.topic !== "all") filter.topic = String(req.query.topic);
        if (req.query.status && req.query.status !== "all") filter.status = String(req.query.status);
        if (req.query.platform && req.query.platform !== "all") filter.platform = String(req.query.platform).toLowerCase();
        if (req.query.assignedAdminId) filter.assignedAdminId = String(req.query.assignedAdminId);
        if (req.query.unreadOnly === "true") filter.unreadByAdminCount = { $gt: 0 };
        if (req.query.search) {
            const q = String(req.query.search).trim();
            filter.$or = [
                { conversationCode: { $regex: q, $options: "i" } },
                { subject: { $regex: q, $options: "i" } },
                { createdByEmail: { $regex: q, $options: "i" } },
                { workspaceName: { $regex: q, $options: "i" } },
            ];
        }

        const [conversations, reviewers, unreadAgg] = await Promise.all([
            AdminConversation.find(filter).sort({ lastMessageAt: -1 }).limit(100).lean(),
            User.find({ role: ROLES.SUPER_ADMIN, isActive: { $ne: false } }).select("_id name email").lean(),
            AdminConversation.aggregate([{ $group: { _id: null, unread: { $sum: "$unreadByAdminCount" } } }]),
        ]);

        res.json({
            success: true,
            conversations,
            reviewers,
            totalUnreadByAdmin: unreadAgg[0]?.unread || 0,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/:id", async (req, res) => {
    try {
        const conversation = await AdminConversation.findById(req.params.id);
        if (!conversation) return res.status(404).json({ success: false, message: "Conversation not found." });

        conversation.unreadByAdminCount = 0;
        conversation.lastReadByAdminAt = new Date();
        await conversation.save();

        const messages = await AdminConversationMessage.find({ conversationId: conversation._id })
            .sort({ createdAt: 1 })
            .lean();

        res.json({ success: true, conversation, messages });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/:id/assign", async (req, res) => {
    try {
        const adminId = String(req.body?.adminId || "").trim();
        const admin = await User.findOne({ _id: adminId, role: ROLES.SUPER_ADMIN }).select("_id name email").lean();
        if (!admin) return res.status(404).json({ success: false, message: "Super Admin assignee not found." });

        const conversation = await AdminConversation.findByIdAndUpdate(
            req.params.id,
            { $set: { assignedAdminId: String(admin._id), assignedAdminEmail: admin.email } },
            { new: true }
        );
        if (!conversation) return res.status(404).json({ success: false, message: "Conversation not found." });

        await logAudit({
            req,
            action: "super_admin.conversation.assign",
            resourceType: "AdminConversation",
            resourceId: conversation.conversationCode,
            metadata: { assignedAdminEmail: admin.email },
        });
        res.json({ success: true, conversation });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/:id/status", async (req, res) => {
    try {
        const status = String(req.body?.status || "").trim();
        const priority = req.body?.priority;
        const setFields = {};
        if (status) {
            if (!CONVERSATION_STATUSES.includes(status)) {
                return res.status(400).json({ success: false, message: `Invalid status "${status}".` });
            }
            setFields.status = status;
        }
        if (["low", "normal", "high", "urgent"].includes(priority)) {
            setFields.priority = priority;
        }

        const conversation = await AdminConversation.findByIdAndUpdate(req.params.id, { $set: setFields }, { new: true });
        if (!conversation) return res.status(404).json({ success: false, message: "Conversation not found." });

        await logAudit({
            req,
            action: "super_admin.conversation.status",
            resourceType: "AdminConversation",
            resourceId: conversation.conversationCode,
            metadata: setFields,
        });
        res.json({ success: true, conversation });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Super Admin replies with visibility: "public" OR "internal_note" (internal notes never notify or expose to user)
router.post("/:id/messages", async (req, res) => {
    try {
        const conversation = await AdminConversation.findById(req.params.id);
        if (!conversation) return res.status(404).json({ success: false, message: "Conversation not found." });

        const visibility = req.body?.visibility === "internal_note" ? "internal_note" : "public";
        const body = String(req.body?.body || "").trim();
        if (!body) return res.status(400).json({ success: false, message: "Message body is required." });

        const msg = await AdminConversationMessage.create({
            conversationId: conversation._id,
            workspaceOwnerId: conversation.workspaceOwnerId,
            senderId: req.user._id,
            senderRole: "SUPER_ADMIN",
            senderName: req.user.name,
            senderEmail: req.user.email,
            visibility,
            body: body.slice(0, 4000),
            attachments: sanitizeAttachments(req.body?.attachments),
        });

        if (visibility === "public") {
            conversation.unreadByUserCount = (conversation.unreadByUserCount || 0) + 1;
            conversation.status = "awaiting_user";
            conversation.lastMessageAt = new Date();
            conversation.lastPublicMessagePreview = body.slice(0, 140);

            await createNotification({
                userId: conversation.createdByUserId,
                workspaceOwnerId: conversation.workspaceOwnerId,
                type: "super_admin_message",
                title: `Super Admin Reply (${conversation.conversationCode})`,
                message: body.slice(0, 120),
                severity: "info",
                link: "/dashboard/notifications",
                metadata: { conversationId: String(conversation._id), topic: conversation.topic },
            });
        }
        await conversation.save();

        await logAudit({
            req,
            action: visibility === "internal_note" ? "super_admin.conversation.internal_note" : "super_admin.conversation.reply",
            resourceType: "AdminConversation",
            resourceId: conversation.conversationCode,
        });

        res.status(201).json({ success: true, message: msg, conversation });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
