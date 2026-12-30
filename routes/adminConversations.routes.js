import crypto from "crypto";
import express from "express";
import multer from "multer";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId, ROLES } from "../lib/rbac.js";
import AdminConversation, { CONVERSATION_TOPICS } from "../models/adminConversation.model.js";
import AdminConversationMessage from "../models/adminConversationMessage.model.js";
import PlatformAccessRequest from "../models/platformAccessRequest.model.js";
import User from "../models/user.model.js";
import { findForbiddenSecretField } from "../integrations/platformDirectory.catalog.js";
import { uploadTemporaryMedia } from "../services/cloudinary.service.js";
import { createNotification } from "../services/notification.service.js";
import { logAudit } from "../services/audit.service.js";

const router = express.Router();
router.use(authMiddleware);

const ALLOWED_MIMES = new Set([
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/gif",
    "application/pdf",
    "text/plain",
]);

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
        if (!ALLOWED_MIMES.has(file.mimetype)) {
            return cb(new Error(`Unsupported attachment type "${file.mimetype}".`));
        }
        cb(null, true);
    },
});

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

router.post(
    "/upload",
    authorizePermissions(PERMISSIONS.settings.update),
    (req, res, next) => {
        upload.single("file")(req, res, (err) => {
            if (err) return res.status(400).json({ success: false, message: err.message });
            next();
        });
    },
    async (req, res) => {
        try {
            if (!req.file) return res.status(400).json({ success: false, message: "No file provided." });
            if (!process.env.CLOUDINARY_CLOUD_NAME || !process.env.CLOUDINARY_API_KEY || !process.env.CLOUDINARY_API_SECRET) {
                return res.status(503).json({
                    success: false,
                    code: "STORAGE_NOT_CONFIGURED",
                    message: "Cloudinary storage is not configured on this server.",
                });
            }
            const uploaded = await uploadTemporaryMedia(req.file.buffer, {
                folder: "cortex_support_attachments",
                resourceType: req.file.mimetype.startsWith("image/") ? "image" : "raw",
                filename: req.file.originalname,
            });
            res.status(201).json({
                success: true,
                attachment: {
                    title: req.body?.title || req.file.originalname,
                    url: uploaded.secure_url,
                    publicId: uploaded.public_id,
                    mimeType: req.file.mimetype,
                    bytes: req.file.size,
                },
            });
        } catch (err) {
            res.status(500).json({ success: false, message: err.message });
        }
    }
);

// List workspace's conversations with Super Admin
router.get("/", authorizePermissions(PERMISSIONS.settings.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const filter = { workspaceOwnerId: ownerId };
        if (req.query.topic && req.query.topic !== "all") filter.topic = String(req.query.topic);
        if (req.query.status && req.query.status !== "all") filter.status = String(req.query.status);
        if (req.query.platform && req.query.platform !== "all") filter.platform = String(req.query.platform).toLowerCase();
        if (req.query.platformAccessRequestId) filter.platformAccessRequestId = String(req.query.platformAccessRequestId);
        if (req.query.search) {
            const q = String(req.query.search).trim();
            filter.$or = [
                { subject: { $regex: q, $options: "i" } },
                { conversationCode: { $regex: q, $options: "i" } },
            ];
        }

        const conversations = await AdminConversation.find(filter).sort({ lastMessageAt: -1 }).limit(100).lean();
        const totalUnread = conversations.reduce((acc, c) => acc + (c.unreadByUserCount || 0), 0);
        res.json({ success: true, conversations, totalUnread, topics: CONVERSATION_TOPICS });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Get single conversation + PUBLIC messages ONLY (strictly excludes visibility: "internal_note")
router.get("/:id", authorizePermissions(PERMISSIONS.settings.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const conversation = await AdminConversation.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!conversation) return res.status(404).json({ success: false, message: "Conversation not found." });

        conversation.unreadByUserCount = 0;
        conversation.lastReadByUserAt = new Date();
        await conversation.save();

        const messages = await AdminConversationMessage.find({
            conversationId: conversation._id,
            visibility: "public",
        })
            .sort({ createdAt: 1 })
            .lean();

        res.json({ success: true, conversation, messages });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Create a new Admin <-> Super Admin conversation thread (or link to PlatformAccessRequest)
router.post("/", authorizePermissions(PERMISSIONS.settings.update), async (req, res) => {
    try {
        const forbidden = findForbiddenSecretField(req.body);
        if (forbidden) {
            return res.status(400).json({
                success: false,
                code: "SECRET_FIELD_FORBIDDEN",
                message: `Never include passwords, OTPs, or OAuth tokens in messages (${forbidden}).`,
            });
        }

        const ownerId = resolveWorkspaceOwnerId(req.user);
        const subject = String(req.body?.subject || "").trim();
        const messageBody = String(req.body?.message || "").trim();
        const topic = CONVERSATION_TOPICS.includes(req.body?.topic) ? req.body.topic : "other";
        const platform = req.body?.platform ? String(req.body.platform).toLowerCase().trim() : null;

        if (!subject || !messageBody) {
            return res.status(400).json({ success: false, message: "subject and message are required." });
        }

        let accessReq = null;
        if (req.body?.platformAccessRequestId) {
            accessReq = await PlatformAccessRequest.findOne({
                _id: req.body.platformAccessRequestId,
                workspaceOwnerId: ownerId,
            }).lean();
            if (!accessReq) {
                return res.status(404).json({ success: false, message: "Referenced platform access request not found in workspace." });
            }
        }

        const conversationCode = `SUP-${new Date().getUTCFullYear()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
        const conversation = await AdminConversation.create({
            conversationCode,
            workspaceOwnerId: ownerId,
            workspaceName: req.user.workspace?.name || `${req.user.name}'s Workspace`,
            createdByUserId: req.user._id,
            createdByEmail: req.user.email,
            subject,
            topic,
            platform: platform || accessReq?.platform || null,
            platformAccessRequestId: accessReq?._id || null,
            platformAccessRequestCode: accessReq?.requestCode || null,
            status: "awaiting_admin",
            assignedAdminId: accessReq?.assignedReviewerId || null,
            assignedAdminEmail: accessReq?.assignedReviewerEmail || null,
            unreadByUserCount: 0,
            unreadByAdminCount: 1,
            lastMessageAt: new Date(),
            lastPublicMessagePreview: messageBody.slice(0, 140),
        });

        const msg = await AdminConversationMessage.create({
            conversationId: conversation._id,
            workspaceOwnerId: ownerId,
            senderId: req.user._id,
            senderRole: req.user.role === ROLES.SUPER_ADMIN ? "SUPER_ADMIN" : "ADMIN",
            senderName: req.user.name,
            senderEmail: req.user.email,
            visibility: "public",
            body: messageBody.slice(0, 4000),
            attachments: sanitizeAttachments(req.body?.attachments),
        });

        const targetAdminIds = conversation.assignedAdminId
            ? [conversation.assignedAdminId]
            : (await User.find({ role: ROLES.SUPER_ADMIN, isActive: { $ne: false } }).select("_id").lean()).map((u) => String(u._id));

        for (const aid of targetAdminIds) {
            await createNotification({
                userId: aid,
                workspaceOwnerId: aid,
                type: "admin_message",
                title: `New Support Thread (${conversationCode})`,
                message: `${req.user.email}: ${subject}`,
                severity: "info",
                link: "/super-admin",
                metadata: { conversationId: String(conversation._id), topic },
            });
        }

        await logAudit({
            req,
            action: "admin_conversation.created",
            resourceType: "AdminConversation",
            resourceId: conversationCode,
        });

        res.status(201).json({ success: true, conversation, message: msg });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Send a reply as workspace user (visibility is strictly forced to "public")
router.post("/:id/messages", authorizePermissions(PERMISSIONS.settings.update), async (req, res) => {
    try {
        if (req.body?.visibility === "internal_note" && req.user.role !== ROLES.SUPER_ADMIN) {
            return res.status(403).json({ success: false, message: "Workspace users cannot post internal notes." });
        }
        const forbidden = findForbiddenSecretField(req.body);
        if (forbidden) {
            return res.status(400).json({
                success: false,
                code: "SECRET_FIELD_FORBIDDEN",
                message: `Never include passwords, OTPs, or tokens (${forbidden}).`,
            });
        }

        const ownerId = resolveWorkspaceOwnerId(req.user);
        const conversation = await AdminConversation.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!conversation) return res.status(404).json({ success: false, message: "Conversation not found." });

        const body = String(req.body?.body || "").trim();
        if (!body) return res.status(400).json({ success: false, message: "Message body is required." });

        const msg = await AdminConversationMessage.create({
            conversationId: conversation._id,
            workspaceOwnerId: ownerId,
            senderId: req.user._id,
            senderRole: "ADMIN",
            senderName: req.user.name,
            senderEmail: req.user.email,
            visibility: "public",
            body: body.slice(0, 4000),
            attachments: sanitizeAttachments(req.body?.attachments),
        });

        conversation.status = "awaiting_admin";
        conversation.unreadByAdminCount = (conversation.unreadByAdminCount || 0) + 1;
        conversation.lastMessageAt = new Date();
        conversation.lastPublicMessagePreview = body.slice(0, 140);
        await conversation.save();

        const targetAdminIds = conversation.assignedAdminId
            ? [conversation.assignedAdminId]
            : (await User.find({ role: ROLES.SUPER_ADMIN, isActive: { $ne: false } }).select("_id").lean()).map((u) => String(u._id));

        for (const aid of targetAdminIds) {
            await createNotification({
                userId: aid,
                workspaceOwnerId: aid,
                type: "admin_message",
                title: `Reply on ${conversation.conversationCode}`,
                message: `${req.user.email}: ${body.slice(0, 100)}`,
                severity: "info",
                link: "/super-admin",
                metadata: { conversationId: String(conversation._id) },
            });
        }

        res.status(201).json({ success: true, message: msg, conversation });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
