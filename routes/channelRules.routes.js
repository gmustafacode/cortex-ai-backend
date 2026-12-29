import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import ChannelRule from "../models/channelRule.model.js";
import SocialAccount from "../models/socialAccount.model.js";
import { logAudit } from "../services/audit.service.js";

const router = express.Router();
router.use(authMiddleware);

const sanitizeHashtags = (input) => {
    if (!input) return [];
    const arr = Array.isArray(input) ? input : String(input).split(/[,\s]+/);
    return arr
        .map((s) => String(s || "").trim().replace(/^#+/, ""))
        .filter(Boolean)
        .map((s) => `#${s}`);
};

const VALID_DAYS = new Set(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]);

router.get("/", authorizePermissions(PERMISSIONS.socialAccounts.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const filter = { workspaceOwnerId: ownerId };
        if (req.query.platform) filter.platform = String(req.query.platform).toLowerCase();
        if (req.query.enabled === "true" || req.query.enabled === "false") {
            filter.enabled = req.query.enabled === "true";
        }

        const [rules, channels] = await Promise.all([
            ChannelRule.find(filter).sort({ createdAt: -1 }).lean(),
            SocialAccount.find({
                userId: { $in: [String(req.user._id), ownerId] },
                isConnected: true,
            })
                .select("_id platform name username avatar status")
                .lean(),
        ]);

        res.json({ success: true, rules, channels });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/", authorizePermissions(PERMISSIONS.socialAccounts.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const name = String(req.body?.name || "").trim();
        if (!name) {
            return res.status(400).json({ success: false, message: "Rule name is required." });
        }

        let socialAccountId = null;
        if (req.body.socialAccountId) {
            const ownedAcc = await SocialAccount.findOne({
                _id: req.body.socialAccountId,
                userId: { $in: [String(req.user._id), ownerId] },
            }).select("_id");
            if (!ownedAcc) {
                return res.status(404).json({ success: false, message: "Referenced channel account not found in workspace." });
            }
            socialAccountId = ownedAcc._id;
        }

        const allowedDays = Array.isArray(req.body.allowedDays)
            ? req.body.allowedDays.map((d) => String(d).toLowerCase()).filter((d) => VALID_DAYS.has(d))
            : ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

        const rule = await ChannelRule.create({
            workspaceOwnerId: ownerId,
            createdBy: String(req.user._id),
            name,
            platform: String(req.body.platform || "all").toLowerCase().trim(),
            socialAccountId,
            enabled: req.body.enabled !== false,
            requireApproval: Boolean(req.body.requireApproval),
            defaultHashtags: sanitizeHashtags(req.body.defaultHashtags),
            captionPrefix: String(req.body.captionPrefix || "").slice(0, 500),
            captionSuffix: String(req.body.captionSuffix || "").slice(0, 500),
            autoShortenLinks: Boolean(req.body.autoShortenLinks),
            timezone: String(req.body.timezone || "UTC"),
            quietHoursStart: String(req.body.quietHoursStart || ""),
            quietHoursEnd: String(req.body.quietHoursEnd || ""),
            allowedDays: allowedDays.length > 0 ? allowedDays : ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
            maxPostsPerDay:
                req.body.maxPostsPerDay !== null && req.body.maxPostsPerDay !== undefined && req.body.maxPostsPerDay !== ""
                    ? Math.max(1, Number(req.body.maxPostsPerDay))
                    : null,
            retryPolicy: {
                maxRetries: Math.min(10, Math.max(0, Number(req.body.retryPolicy?.maxRetries ?? 3))),
                backoffMinutes: Math.min(120, Math.max(1, Number(req.body.retryPolicy?.backoffMinutes ?? 5))),
            },
            notes: String(req.body.notes || "").slice(0, 500),
        });

        await logAudit({
            req,
            action: "channel_rule.create",
            resourceType: "channel_rule",
            resourceId: rule._id,
            metadata: { name: rule.name, platform: rule.platform },
        }).catch(() => {});

        res.status(201).json({ success: true, rule });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/:id", authorizePermissions(PERMISSIONS.socialAccounts.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const existing = await ChannelRule.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!existing) return res.status(404).json({ success: false, message: "Channel rule not found." });

        const updates = {};
        if (typeof req.body.name === "string" && req.body.name.trim()) updates.name = req.body.name.trim();
        if (typeof req.body.platform === "string") updates.platform = req.body.platform.toLowerCase().trim();
        if (typeof req.body.enabled === "boolean") updates.enabled = req.body.enabled;
        if (typeof req.body.requireApproval === "boolean") updates.requireApproval = req.body.requireApproval;
        if (req.body.defaultHashtags !== undefined) updates.defaultHashtags = sanitizeHashtags(req.body.defaultHashtags);
        if (typeof req.body.captionPrefix === "string") updates.captionPrefix = req.body.captionPrefix.slice(0, 500);
        if (typeof req.body.captionSuffix === "string") updates.captionSuffix = req.body.captionSuffix.slice(0, 500);
        if (typeof req.body.autoShortenLinks === "boolean") updates.autoShortenLinks = req.body.autoShortenLinks;
        if (typeof req.body.timezone === "string") updates.timezone = req.body.timezone;
        if (typeof req.body.quietHoursStart === "string") updates.quietHoursStart = req.body.quietHoursStart;
        if (typeof req.body.quietHoursEnd === "string") updates.quietHoursEnd = req.body.quietHoursEnd;
        if (Array.isArray(req.body.allowedDays)) {
            const cleaned = req.body.allowedDays.map((d) => String(d).toLowerCase()).filter((d) => VALID_DAYS.has(d));
            if (cleaned.length > 0) updates.allowedDays = cleaned;
        }
        if (req.body.maxPostsPerDay !== undefined) {
            updates.maxPostsPerDay =
                req.body.maxPostsPerDay === null || req.body.maxPostsPerDay === ""
                    ? null
                    : Math.max(1, Number(req.body.maxPostsPerDay));
        }
        if (req.body.retryPolicy && typeof req.body.retryPolicy === "object") {
            updates.retryPolicy = {
                maxRetries: Math.min(10, Math.max(0, Number(req.body.retryPolicy.maxRetries ?? existing.retryPolicy?.maxRetries ?? 3))),
                backoffMinutes: Math.min(120, Math.max(1, Number(req.body.retryPolicy.backoffMinutes ?? existing.retryPolicy?.backoffMinutes ?? 5))),
            };
        }
        if (typeof req.body.notes === "string") updates.notes = req.body.notes.slice(0, 500);

        const rule = await ChannelRule.findOneAndUpdate(
            { _id: req.params.id, workspaceOwnerId: ownerId },
            { $set: updates },
            { new: true }
        );

        await logAudit({
            req,
            action: "channel_rule.update",
            resourceType: "channel_rule",
            resourceId: rule._id,
        }).catch(() => {});

        res.json({ success: true, rule });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/:id/toggle", authorizePermissions(PERMISSIONS.socialAccounts.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const existing = await ChannelRule.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!existing) return res.status(404).json({ success: false, message: "Channel rule not found." });

        existing.enabled = !existing.enabled;
        await existing.save();

        await logAudit({
            req,
            action: "channel_rule.toggle",
            resourceType: "channel_rule",
            resourceId: existing._id,
            metadata: { enabled: existing.enabled },
        }).catch(() => {});

        res.json({ success: true, rule: existing });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.delete("/:id", authorizePermissions(PERMISSIONS.socialAccounts.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const deleted = await ChannelRule.findOneAndDelete({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!deleted) return res.status(404).json({ success: false, message: "Channel rule not found." });

        await logAudit({
            req,
            action: "channel_rule.delete",
            resourceType: "channel_rule",
            resourceId: req.params.id,
        }).catch(() => {});

        res.json({ success: true, deletedId: req.params.id });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
