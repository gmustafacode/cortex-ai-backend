import express from "express";
import mongoose from "mongoose";
import authMiddleware from "../middleware/auth.js";
import { authorizeRoles } from "../middleware/rbac.js";
import { ROLES, isValidRole } from "../lib/rbac.js";
import User from "../models/user.model.js";
import Workspace from "../models/workspace.model.js";
import Subscription from "../models/subscription.model.js";
import AuditLog from "../models/auditLog.model.js";
import ScheduledPost from "../models/scheduledPost.model.js";
import SocialAccount from "../models/socialAccount.model.js";
import GlobalSetting from "../models/globalSetting.model.js";
import { getPlatforms, updatePlatformStatus } from "../controllers/platform.controller.js";
import { getConfiguredProviders } from "../services/aiProvider.service.js";
import { logAudit } from "../services/audit.service.js";
import { PLAN_CATALOG } from "../services/quota.service.js";

const router = express.Router();

// Strictly SUPER_ADMIN only — fails closed
router.use(authMiddleware, authorizeRoles(ROLES.SUPER_ADMIN));

router.get("/overview", async (_req, res) => {
    try {
        const [users, workspaces, accounts, postsPublished, postsPending, postsNeedsAction, subscriptions] = await Promise.all([
            User.countDocuments({}),
            Workspace.countDocuments({}),
            SocialAccount.countDocuments({ isConnected: true }),
            ScheduledPost.countDocuments({ status: "published" }),
            ScheduledPost.countDocuments({ status: { $in: ["pending", "scheduled", "awaiting_approval"] } }),
            ScheduledPost.countDocuments({ status: { $in: ["failed", "needs_action"] } }),
            Subscription.aggregate([{ $group: { _id: "$plan", count: { $sum: 1 } } }]),
        ]);
        res.json({
            success: true,
            metrics: { users, workspaces, connectedAccounts: accounts, postsPublished, postsPending, postsNeedsAction },
            subscriptionsByPlan: Object.fromEntries(subscriptions.map((s) => [s._id, s.count])),
            health: {
                database: mongoose.connection.readyState === 1 ? "connected" : "disconnected",
                uptimeSeconds: Math.round(process.uptime()),
                memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
                aiProviders: getConfiguredProviders(),
            },
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/users", async (req, res) => {
    try {
        const page = Math.max(1, Number(req.query.page) || 1);
        const limit = Math.min(100, Number(req.query.limit) || 25);
        const [users, total] = await Promise.all([
            User.find({}).select("-password").sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
            User.countDocuments({}),
        ]);
        res.json({ success: true, users, pagination: { page, limit, total } });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/users/:id/status", async (req, res) => {
    try {
        const { status } = req.body;
        if (!["active", "suspended"].includes(status)) {
            return res.status(400).json({ success: false, message: "status must be active or suspended." });
        }
        const user = await User.findByIdAndUpdate(req.params.id, { $set: { status } }, { new: true }).select("-password");
        if (!user) return res.status(404).json({ success: false, message: "User not found." });
        await logAudit({ req, action: `admin.user_${status}`, resourceType: "user", resourceId: user._id });
        res.json({ success: true, user });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/users/:id/role", async (req, res) => {
    try {
        const role = String(req.body.role || "").toUpperCase();
        if (!isValidRole(role)) return res.status(400).json({ success: false, message: "Invalid role." });
        const user = await User.findByIdAndUpdate(
            req.params.id,
            { $set: { role, roleGrantedBy: String(req.user._id), roleChangedAt: new Date() } },
            { new: true }
        ).select("-password");
        if (!user) return res.status(404).json({ success: false, message: "User not found." });
        await logAudit({ req, action: "admin.user_role_change", resourceType: "user", resourceId: user._id, metadata: { role } });
        res.json({ success: true, user });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/workspaces", async (_req, res) => {
    try {
        const workspaces = await Workspace.find({}).sort({ createdAt: -1 }).limit(100).lean();
        res.json({ success: true, workspaces });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/subscriptions/:workspaceOwnerId", async (req, res) => {
    try {
        const plan = String(req.body.plan || "").toLowerCase();
        if (!PLAN_CATALOG[plan]) return res.status(400).json({ success: false, message: "Invalid plan." });
        const sub = await Subscription.findOneAndUpdate(
            { workspaceOwnerId: req.params.workspaceOwnerId },
            { $set: { plan, limits: PLAN_CATALOG[plan].limits, status: req.body.status || "active", lastSyncedAt: new Date() } },
            { upsert: true, new: true }
        );
        await logAudit({ req, action: "admin.subscription_update", resourceType: "subscription", resourceId: req.params.workspaceOwnerId, metadata: { plan } });
        res.json({ success: true, subscription: sub });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/audit-logs", async (req, res) => {
    try {
        const limit = Math.min(200, Number(req.query.limit) || 50);
        const filter = {};
        if (req.query.action) filter.action = String(req.query.action);
        const logs = await AuditLog.find(filter).sort({ createdAt: -1 }).limit(limit).lean();
        res.json({ success: true, logs });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/settings", async (_req, res) => {
    try {
        const settings = await GlobalSetting.find({}).lean();
        res.json({ success: true, settings });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.put("/settings/:key", async (req, res) => {
    try {
        const setting = await GlobalSetting.findOneAndUpdate(
            { key: req.params.key },
            { $set: { value: req.body.value, description: req.body.description || "", updatedBy: String(req.user._id) } },
            { upsert: true, new: true }
        );
        await logAudit({ req, action: "admin.setting_update", resourceType: "global_setting", resourceId: req.params.key });
        res.json({ success: true, setting });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/platforms", getPlatforms);
router.patch("/platforms/:platform/status", updatePlatformStatus);

export default router;
