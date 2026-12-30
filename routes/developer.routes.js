import express from "express";
import crypto from "crypto";
import axios from "axios";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import WebhookEndpoint from "../models/webhookEndpoint.model.js";
import ApiKey from "../models/apiKey.model.js";
import { hashToken } from "../utils/encryption.js";
import { publishPost } from "../services/posting.service.js";
import { consumeApiQuota, reservePostCredit, commitPostCredit, releasePostCredit, getUsageSummary } from "../services/quota.service.js";

const router = express.Router();

// ─── Public API (x-api-key authenticated, for n8n / Zapier / External Apps) ─
router.post("/public/posts", async (req, res) => {
    try {
        const rawKey = String(req.headers["x-api-key"] || "");
        if (!rawKey) return res.status(401).json({ success: false, message: "Missing x-api-key header." });
        const keyDoc = await ApiKey.findOne({ keyHash: hashToken(rawKey), isActive: true });
        if (!keyDoc) return res.status(401).json({ success: false, message: "Invalid or revoked API key." });

        await ApiKey.updateOne({ _id: keyDoc._id }, { $set: { lastUsedAt: new Date() } }).catch(() => {});

        // Separate customer-facing API quota check
        const apiQuota = await consumeApiQuota({
            workspaceOwnerId: keyDoc.workspaceOwnerId,
            userId: keyDoc.userId,
            keyId: keyDoc._id,
            endpoint: "/api/developer/public/posts",
        });
        if (!apiQuota.allowed) {
            return res.status(429).json({
                success: false,
                code: "API_QUOTA_EXCEEDED",
                window: apiQuota.window,
                message: `Customer API quota exhausted (${apiQuota.window}: ${apiQuota.used}/${apiQuota.limit}).`,
            });
        }

        const { platform, content, contentText, mediaUrl, title } = req.body || {};
        if (!platform || !(content || contentText)) {
            return res.status(400).json({ success: false, message: "platform and content are required." });
        }

        const jobId = `pubapi:${keyDoc.workspaceOwnerId}:${Date.now()}:${crypto.randomBytes(4).toString("hex")}`;
        const postQuota = await reservePostCredit({
            workspaceOwnerId: keyDoc.workspaceOwnerId,
            userId: keyDoc.userId,
            jobId,
            destinationCount: 1,
            source: "api",
        });
        if (!postQuota.allowed) {
            return res.status(402).json({
                success: false,
                code: "QUOTA_EXCEEDED",
                window: postQuota.window,
                message: `Publishing quota reached (${postQuota.window}: ${postQuota.used}/${postQuota.limit}).`,
            });
        }

        try {
            const result = await publishPost({
                userId: keyDoc.userId,
                workspaceOwnerId: keyDoc.workspaceOwnerId,
                platform,
                contentText: contentText || content,
                mediaUrl,
                title,
            });
            await commitPostCredit({ workspaceOwnerId: keyDoc.workspaceOwnerId, jobId, destinationCount: 1, publishedCount: 1 });
            res.json({ success: true, platform, result, apiRemaining: apiQuota.remaining });
        } catch (pubErr) {
            await releasePostCredit({ workspaceOwnerId: keyDoc.workspaceOwnerId, jobId, reason: pubErr.message });
            throw pubErr;
        }
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

// Customer API Usage check endpoint
router.get("/public/usage", async (req, res) => {
    try {
        const rawKey = String(req.headers["x-api-key"] || "");
        if (!rawKey) return res.status(401).json({ success: false, message: "Missing x-api-key header." });
        const keyDoc = await ApiKey.findOne({ keyHash: hashToken(rawKey), isActive: true });
        if (!keyDoc) return res.status(401).json({ success: false, message: "Invalid or revoked API key." });

        const apiQuota = await consumeApiQuota({
            workspaceOwnerId: keyDoc.workspaceOwnerId,
            userId: keyDoc.userId,
            keyId: keyDoc._id,
            endpoint: "/api/developer/public/usage",
        });
        if (!apiQuota.allowed) {
            return res.status(429).json({ success: false, code: "API_QUOTA_EXCEEDED", window: apiQuota.window, message: "API quota reached." });
        }
        const summary = await getUsageSummary(keyDoc.workspaceOwnerId);
        res.json({ success: true, summary });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.use(authMiddleware);

// ─── Outbound Webhooks CRUD (n8n / Zapier / Custom) ────────────────────────
router.get("/webhooks", authorizePermissions(PERMISSIONS.webhooks.read), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const webhooks = await WebhookEndpoint.find({ workspaceOwnerId: ownerId }).sort({ createdAt: -1 }).lean();
    res.json({ success: true, webhooks });
});

router.post("/webhooks", authorizePermissions(PERMISSIONS.webhooks.manage), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const { name, url, events, source } = req.body || {};
    if (!name?.trim() || !/^https?:\/\//i.test(String(url || ""))) {
        return res.status(400).json({ success: false, message: "Valid webhook name and https:// URL are required." });
    }
    const secret = `whsec_${crypto.randomBytes(24).toString("hex")}`;
    const webhook = await WebhookEndpoint.create({
        workspaceOwnerId: ownerId,
        name: name.trim(),
        url: url.trim(),
        secret,
        events: Array.isArray(events) && events.length > 0 ? events : ["post.published", "post.failed"],
        source: ["custom", "n8n", "zapier", "make"].includes(source) ? source : "custom",
    });
    res.status(201).json({ success: true, webhook });
});

router.post("/webhooks/:id/test", authorizePermissions(PERMISSIONS.webhooks.manage), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const webhook = await WebhookEndpoint.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
    if (!webhook) return res.status(404).json({ success: false, message: "Webhook not found." });

    const payload = { event: "cortex.webhook.test", timestamp: new Date().toISOString(), workspaceOwnerId: ownerId };
    const sig = crypto.createHmac("sha256", webhook.secret).update(JSON.stringify(payload)).digest("hex");
    try {
        const resp = await axios.post(webhook.url, payload, {
            timeout: 10000,
            headers: { "X-Cortex-Signature": sig, "Content-Type": "application/json" },
        });
        webhook.lastDeliveredAt = new Date();
        webhook.lastStatusCode = resp.status;
        await webhook.save();
        res.json({ success: true, statusCode: resp.status });
    } catch (err) {
        webhook.failureCount += 1;
        webhook.lastStatusCode = err?.response?.status || 0;
        await webhook.save();
        res.status(502).json({ success: false, message: `Webhook delivery failed: ${err.message}` });
    }
});

router.delete("/webhooks/:id", authorizePermissions(PERMISSIONS.webhooks.manage), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    await WebhookEndpoint.deleteOne({ _id: req.params.id, workspaceOwnerId: ownerId });
    res.json({ success: true });
});

// ─── Public API Keys CRUD ───────────────────────────────────────────────────
router.get("/api-keys", authorizePermissions(PERMISSIONS.settings.read), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const keys = await ApiKey.find({ workspaceOwnerId: ownerId }).select("-keyHash").sort({ createdAt: -1 }).lean();
    res.json({ success: true, apiKeys: keys });
});

router.post("/api-keys", authorizePermissions(PERMISSIONS.settings.update), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const name = String(req.body?.name || "Default API Key").trim();
    const rawKey = `cx_live_${crypto.randomBytes(24).toString("hex")}`;
    const apiKey = await ApiKey.create({
        workspaceOwnerId: ownerId,
        userId: String(req.user._id),
        name,
        keyHash: hashToken(rawKey),
        keyPrefix: rawKey.slice(0, 14),
        scopes: ["posts:write", "posts:read"],
    });
    res.status(201).json({
        success: true,
        apiKey: { _id: apiKey._id, name: apiKey.name, keyPrefix: apiKey.keyPrefix, createdAt: apiKey.createdAt },
        plainTextKey: rawKey, // Shown once at creation
    });
});

router.delete("/api-keys/:id", authorizePermissions(PERMISSIONS.settings.update), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    await ApiKey.deleteOne({ _id: req.params.id, workspaceOwnerId: ownerId });
    res.json({ success: true });
});

export default router;
