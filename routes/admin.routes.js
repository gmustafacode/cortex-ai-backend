import express from "express";
import mongoose from "mongoose";
import authMiddleware from "../middleware/auth.js";
import { authorizeRoles } from "../middleware/rbac.js";
import { ROLES, WORKSPACE_ROLES, PERMISSIONS, isValidRole, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import User from "../models/user.model.js";
import Workspace from "../models/workspace.model.js";
import Subscription from "../models/subscription.model.js";
import Plan from "../models/plan.model.js";
import Payment from "../models/payment.model.js";
import Invoice from "../models/invoice.model.js";
import Coupon from "../models/coupon.model.js";
import Role from "../models/role.model.js";
import AuditLog from "../models/auditLog.model.js";
import Post from "../models/post.model.js";
import ScheduledPost from "../models/scheduledPost.model.js";
import PublishingLog from "../models/publishingLog.model.js";
import SocialAccount from "../models/socialAccount.model.js";
import TeamMember from "../models/teamMember.model.js";
import GlobalSetting from "../models/globalSetting.model.js";
import QuotaAdjustment from "../models/quotaAdjustment.model.js";
import UsageLedger from "../models/usageLedger.model.js";
import { getPlatforms, updatePlatformStatus } from "../controllers/platform.controller.js";
import { getConfiguredProviders } from "../services/aiProvider.service.js";
import { logAudit } from "../services/audit.service.js";
import { executeSafeSuperAdminUserMutation } from "../services/superAdminSafety.service.js";
import { PRICING_CURRENCY, BILLING_DURATIONS, buildPlanSnapshot, calculateBillingPrice } from "../config/pricing.config.js";
import {
    PLAN_CATALOG,
    getAllPlans,
    getPlanDefinition,
    getOrCreateSubscription,
    getUsageSummary,
    setUserQuotaOverride,
    applyManualQuotaAdjustment,
    resetWorkspaceUsage,
    seedDefaultPlans,
} from "../services/quota.service.js";

const router = express.Router();

// Strictly SUPER_ADMIN only — fails closed
router.use(authMiddleware, authorizeRoles(ROLES.SUPER_ADMIN));

router.get("/overview", async (req, res) => {
    try {
        await seedDefaultPlans();
        const planFilter = String(req.query.plan || "").toLowerCase().trim();
        const statusFilter = String(req.query.status || "").toLowerCase().trim();
        const fromDate = req.query.from ? new Date(String(req.query.from)) : null;
        const toDate = req.query.to ? new Date(String(req.query.to)) : null;
        const dateFilter = {};
        if (fromDate && !Number.isNaN(fromDate.getTime())) dateFilter.$gte = fromDate;
        if (toDate && !Number.isNaN(toDate.getTime())) dateFilter.$lte = toDate;
        const hasDateRange = Object.keys(dateFilter).length > 0;

        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        const subQuery = {};
        if (planFilter) subQuery.plan = planFilter;
        if (statusFilter) subQuery.status = statusFilter;

        const [
            totalUsers,
            activeUsers,
            suspendedUsers,
            blockedUsers,
            newRegistrations30d,
            workspaces,
            connectedAccounts,
            teamSeatsExtra,
            totalPosts,
            postsPublished,
            postsPending,
            postsFailed,
            allSubs,
            subscriptionsByPlan,
            subscriptionsByStatus,
            paidPaymentsAgg,
            refundedPaymentsAgg,
            failedPayments,
            recentPayments,
            recentPubErrors,
            platformBreakdown,
            recentAuditLogs,
            usageByCat,
        ] = await Promise.all([
            User.countDocuments(hasDateRange ? { createdAt: dateFilter } : {}),
            User.countDocuments({ status: "active", isBlocked: { $ne: true }, isActive: { $ne: false } }),
            User.countDocuments({ status: "suspended" }),
            User.countDocuments({ $or: [{ status: "blocked" }, { isBlocked: true }] }),
            User.countDocuments({ createdAt: { $gte: thirtyDaysAgo } }),
            Workspace.countDocuments({}),
            SocialAccount.countDocuments({ isConnected: true }),
            TeamMember.countDocuments({}),
            Post.countDocuments(hasDateRange ? { createdAt: dateFilter } : {}),
            ScheduledPost.countDocuments({ status: "published" }),
            ScheduledPost.countDocuments({ status: { $in: ["pending", "scheduled", "awaiting_approval"] } }),
            ScheduledPost.countDocuments({ status: { $in: ["failed", "needs_action"] } }),
            Subscription.find(subQuery).lean(),
            Subscription.aggregate([{ $group: { _id: "$plan", count: { $sum: 1 } } }]),
            Subscription.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
            Payment.aggregate([
                { $match: { status: "paid", ...(hasDateRange ? { createdAt: dateFilter } : {}) } },
                { $group: { _id: null, totalPkr: { $sum: "$amountPkr" }, totalCents: { $sum: "$amountCents" }, count: { $sum: 1 } } },
            ]),
            Payment.aggregate([
                { $match: { status: { $in: ["refunded", "partially_refunded"] } } },
                { $group: { _id: null, totalPkr: { $sum: "$refundAmountPkr" }, count: { $sum: 1 } } },
            ]),
            Payment.countDocuments({ status: "failed" }),
            Payment.find({}).sort({ createdAt: -1 }).limit(12).lean(),
            PublishingLog.find({ status: { $in: ["failed", "skipped_frozen"] } }).sort({ createdAt: -1 }).limit(12).lean(),
            SocialAccount.aggregate([{ $match: { isConnected: true } }, { $group: { _id: "$platform", count: { $sum: 1 } } }]),
            AuditLog.find({}).sort({ createdAt: -1 }).limit(20).lean(),
            UsageLedger.aggregate([
                { $match: { status: "consumed", ...(hasDateRange ? { createdAt: dateFilter } : {}) } },
                { $group: { _id: "$category", total: { $sum: "$amount" }, ops: { $sum: 1 } } },
            ]),
        ]);

        const plans = await getAllPlans({ includeInactive: true });
        const planMap = new Map(plans.map((p) => [p.id, p]));
        let mrrPkr = 0;
        const revenueByPlan = {};
        const revenueByDuration = {};
        let freeUsers = 0;
        let paidSubscribers = 0;
        let activeSubsCount = 0;
        let expiredSubsCount = 0;
        let cancelledSubsCount = 0;
        let pastDueSubsCount = 0;

        for (const sub of allSubs) {
            if (sub.plan === "free" || sub.status === "free") freeUsers += 1;
            if (["active", "trialing"].includes(sub.status) && sub.plan !== "free" && !sub.isComplimentary) {
                paidSubscribers += 1;
            }
            if (["active", "trialing", "manually_granted", "manually_extended"].includes(sub.status)) activeSubsCount += 1;
            if (sub.status === "expired") expiredSubsCount += 1;
            if (sub.status === "cancelled" || sub.status === "canceled") cancelledSubsCount += 1;
            if (sub.status === "past_due" || sub.status === "grace_period") pastDueSubsCount += 1;

            if (["active", "trialing"].includes(sub.status) && sub.plan !== "free" && !sub.isComplimentary) {
                const planDef = planMap.get(sub.plan) || PLAN_CATALOG[sub.plan];
                const monthlyEq = typeof sub.customPricePkr === "number"
                    ? sub.customPricePkr
                    : (planDef?.priceMonthlyPkr ?? Math.round((planDef?.priceMonthlyCents || 0) / 100));
                const pricing = calculateBillingPrice(monthlyEq, sub.billingCycle || "monthly");
                mrrPkr += pricing.monthlyEquivalentPkr;
                revenueByPlan[sub.plan] = (revenueByPlan[sub.plan] || 0) + pricing.monthlyEquivalentPkr;
                const dur = sub.billingCycle || "monthly";
                revenueByDuration[dur] = (revenueByDuration[dur] || 0) + pricing.finalAmountPkr;
            }
        }

        // Identify workspaces approaching quota limits (>= 80% monthly posts or AI credits)
        const approachingQuota = [];
        const sampleSubs = allSubs.filter((s) => !s.unlimitedPosts && !s.unlimitedAi).slice(0, 35);
        for (const sub of sampleSubs) {
            try {
                const summary = await getUsageSummary(sub.workspaceOwnerId);
                const postPct = summary.buckets?.posts?.monthly?.limit
                    ? Math.round((summary.buckets.posts.monthly.used / summary.buckets.posts.monthly.limit) * 100)
                    : 0;
                const aiPct = summary.buckets?.aiCredits?.monthly?.limit
                    ? Math.round((summary.buckets.aiCredits.monthly.used / summary.buckets.aiCredits.monthly.limit) * 100)
                    : 0;
                if (postPct >= 80 || aiPct >= 80) {
                    approachingQuota.push({
                        workspaceOwnerId: sub.workspaceOwnerId,
                        plan: sub.plan,
                        postPct,
                        aiPct,
                    });
                }
            } catch {
                // Skip edge errors cleanly
            }
        }

        const catMap = Object.fromEntries(usageByCat.map((u) => [u._id, u.total]));

        res.json({
            success: true,
            currency: PRICING_CURRENCY,
            metrics: {
                users: totalUsers,
                activeUsers,
                inactiveUsers: suspendedUsers + blockedUsers,
                suspendedUsers,
                blockedUsers,
                newRegistrations30d,
                freeUsers,
                paidSubscribers,
                activeSubscriptions: activeSubsCount,
                expiredSubscriptions: expiredSubsCount,
                cancelledSubscriptions: cancelledSubsCount,
                pastDueSubscriptions: pastDueSubsCount,
                workspaces,
                connectedAccounts,
                teamSeatsUsed: workspaces + teamSeatsExtra,
                totalPosts,
                postsPublished,
                postsPending,
                postsNeedsAction: postsFailed,
                aiCreditsUsed: catMap.ai_credits || 0,
                publishingCreditsUsed: catMap.posts || postsPublished,
                apiCallsUsed: catMap.api_calls || 0,
                mrrPkr,
                arrPkr: mrrPkr * 12,
                totalRevenuePkr: paidPaymentsAgg[0]?.totalPkr || Math.round((paidPaymentsAgg[0]?.totalCents || 0) / 100),
                refundedPkr: refundedPaymentsAgg[0]?.totalPkr || 0,
                refundsCount: refundedPaymentsAgg[0]?.count || 0,
                paidTransactions: paidPaymentsAgg[0]?.count || 0,
                failedPayments,
                // Legacy Cents fields retained so older consumers do not break
                mrrCents: mrrPkr * 100,
                arrCents: mrrPkr * 1200,
                totalRevenueCents: paidPaymentsAgg[0]?.totalCents || 0,
            },
            revenueByPlan,
            revenueByDuration,
            subscriptionsByPlan: Object.fromEntries(subscriptionsByPlan.map((s) => [s._id, s.count])),
            subscriptionsByStatus: Object.fromEntries(subscriptionsByStatus.map((s) => [s._id, s.count])),
            platformUsage: Object.fromEntries(platformBreakdown.map((p) => [p._id, p.count])),
            approachingQuota,
            recentActivities: recentAuditLogs,
            recentPayments,
            recentErrors: recentPubErrors,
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

// ─── User Management (with Super Admin role safety) ──────────────────────────
router.get("/users", async (req, res) => {
    try {
        const page = Math.max(1, Number(req.query.page) || 1);
        const limit = Math.min(100, Number(req.query.limit) || 25);
        const search = String(req.query.search || "").trim();
        const status = String(req.query.status || "").trim();
        const plan = String(req.query.plan || "").toLowerCase().trim();
        const role = String(req.query.role || "").trim().toUpperCase();

        const filter = {};
        if (search) {
            filter.$or = [
                { name: { $regex: search, $options: "i" } },
                { email: { $regex: search, $options: "i" } },
            ];
        }
        if (["active", "suspended", "blocked"].includes(status)) filter.status = status;
        if (role && isValidRole(role)) filter.role = role;

        const [users, total] = await Promise.all([
            User.find(filter).select("-password").sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
            User.countDocuments(filter),
        ]);

        const ownerIds = users.map((u) => resolveWorkspaceOwnerId(u));
        const subs = await Subscription.find({ workspaceOwnerId: { $in: ownerIds } }).lean();
        const subMap = new Map(subs.map((s) => [s.workspaceOwnerId, s]));

        let enriched = users.map((u) => ({
            ...u,
            subscription: subMap.get(resolveWorkspaceOwnerId(u)) || null,
        }));
        if (plan) {
            enriched = enriched.filter((u) => (u.subscription?.plan || "free") === plan);
        }

        res.json({ success: true, users: enriched, pagination: { page, limit, total } });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/users/:id", async (req, res) => {
    try {
        const user = await User.findById(req.params.id).select("-password").lean();
        if (!user) return res.status(404).json({ success: false, message: "User not found." });
        const ownerId = resolveWorkspaceOwnerId(user);
        const [accounts, subscription, usage, postsCount, payments, invoices, adjustments, teamMembers, logs] = await Promise.all([
            SocialAccount.find({ userId: { $in: [String(user._id), ownerId] } })
                .select("-encryptedAccessToken -encryptedRefreshToken -accessToken -refreshToken")
                .lean(),
            getOrCreateSubscription(ownerId),
            getUsageSummary(ownerId),
            Post.countDocuments({ userId: { $in: [String(user._id), ownerId] } }),
            Payment.find({ workspaceOwnerId: ownerId }).sort({ createdAt: -1 }).limit(25).lean(),
            Invoice.find({ workspaceOwnerId: ownerId }).sort({ createdAt: -1 }).limit(25).lean(),
            QuotaAdjustment.find({ workspaceOwnerId: ownerId }).sort({ createdAt: -1 }).limit(30).lean(),
            TeamMember.find({ ownerId }).lean(),
            AuditLog.find({ $or: [{ actorUserId: String(user._id) }, { resourceId: String(user._id) }, { resourceId: ownerId }] })
                .sort({ createdAt: -1 })
                .limit(30)
                .lean(),
        ]);
        res.json({
            success: true,
            user,
            workspaceOwnerId: ownerId,
            accounts,
            subscription,
            usage,
            postsCount,
            payments,
            invoices,
            adjustments,
            teamMembers,
            activityHistory: logs,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/users/:id", async (req, res) => {
    try {
        const allowed = {};
        if (typeof req.body.name === "string" && req.body.name.trim()) allowed.name = req.body.name.trim();
        if (typeof req.body.email === "string" && req.body.email.trim()) allowed.email = req.body.email.trim().toLowerCase();
        if (typeof req.body.workspaceRole === "string") allowed.workspaceRole = req.body.workspaceRole;
        if (Array.isArray(req.body.customPermissions)) allowed.customPermissions = req.body.customPermissions;
        if (Array.isArray(req.body.allowedPlatforms)) allowed.allowedPlatforms = req.body.allowedPlatforms;
        if (Array.isArray(req.body.disabledPlatforms)) allowed.disabledPlatforms = req.body.disabledPlatforms;
        if (req.body.customRoleId !== undefined) allowed.customRoleId = req.body.customRoleId || null;

        const user = await User.findByIdAndUpdate(req.params.id, { $set: allowed }, { new: true }).select("-password");
        if (!user) return res.status(404).json({ success: false, message: "User not found." });
        await logAudit({ req, action: "admin.user_update", resourceType: "user", resourceId: user._id, metadata: allowed });
        res.json({ success: true, user });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/users/:id/status", async (req, res) => {
    try {
        const { status: rawStatus, isActive: rawIsActive, reason } = req.body || {};
        let targetStatus = rawStatus;
        if (targetStatus === undefined && typeof rawIsActive === "boolean") {
            targetStatus = rawIsActive ? "active" : "deactivated";
        }
        if (!["active", "suspended", "blocked", "deactivated", "inactive"].includes(targetStatus)) {
            return res.status(400).json({
                success: false,
                message: "status must be active, suspended, blocked, or deactivated.",
            });
        }

        const isReactivating = targetStatus === "active";
        const isDeactivated = targetStatus === "deactivated" || targetStatus === "inactive";
        const dbStatus = isDeactivated ? "suspended" : targetStatus;

        const executeUpdate = async (target, session = null) => {
            target.status = dbStatus;
            target.isActive = dbStatus === "active";
            target.isBlocked = dbStatus === "blocked";
            target.blockedReason = dbStatus === "blocked"
                ? (reason || "Blocked by administrator")
                : isDeactivated
                    ? (reason || "Deactivated by administrator")
                    : null;
            target.blockedAt = dbStatus === "blocked" ? new Date() : null;
            target.suspendedAt = dbStatus === "suspended" ? new Date() : null;
            target.deactivatedAt = isDeactivated ? new Date() : null;
            await target.save(session ? { session } : undefined);
            return target;
        };

        let updated;
        if (isReactivating) {
            const u = await User.findById(req.params.id);
            if (!u) return res.status(404).json({ success: false, message: "User not found." });
            updated = await executeUpdate(u);
        } else {
            updated = await executeSafeSuperAdminUserMutation({
                req,
                actingUser: req.user,
                targetUserId: req.params.id,
                operation: "status_change",
                mutate: ({ target, session }) => executeUpdate(target, session),
            });
        }

        const cleanUser = updated.toObject();
        delete cleanUser.password;
        await logAudit({
            req,
            action: `admin.user_${isDeactivated ? "deactivated" : dbStatus}`,
            resourceType: "user",
            resourceId: cleanUser._id,
            metadata: { reason, isActive: cleanUser.isActive },
        });
        res.json({ success: true, user: cleanUser });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.patch("/users/:id/role", async (req, res) => {
    try {
        const role = String(req.body.role || "").toUpperCase();
        if (!isValidRole(role)) return res.status(400).json({ success: false, message: "Invalid role." });

        const applyRole = async (target, session = null) => {
            const previousRole = target.role;
            target.role = role;
            target.roleGrantedBy = String(req.user._id);
            target.roleChangedAt = new Date();
            if (req.body.workspaceRole && WORKSPACE_ROLES[req.body.workspaceRole]) {
                target.workspaceRole = req.body.workspaceRole;
            }
            if (req.body.customRoleId !== undefined) {
                target.customRoleId = req.body.customRoleId || null;
            }
            await target.save(session ? { session } : undefined);
            return { target, previousRole };
        };

        let result;
        if (role === ROLES.SUPER_ADMIN) {
            // Promotion to SUPER_ADMIN is safe and audited, except never bypass checks on unknown IDs
            const t = await User.findById(req.params.id);
            if (!t) return res.status(404).json({ success: false, message: "User not found." });
            result = await applyRole(t);
        } else {
            result = await executeSafeSuperAdminUserMutation({
                req,
                actingUser: req.user,
                targetUserId: req.params.id,
                operation: "role_change",
                mutate: ({ target, session }) => applyRole(target, session),
            });
        }

        const cleanUser = result.target.toObject();
        delete cleanUser.password;
        const actionName = role === ROLES.SUPER_ADMIN
            ? "admin.super_admin_promoted"
            : result.previousRole === ROLES.SUPER_ADMIN
                ? "admin.super_admin_demoted"
                : "admin.user_role_change";
        await logAudit({
            req,
            action: actionName,
            resourceType: "user",
            resourceId: cleanUser._id,
            metadata: { previousRole: result.previousRole, newRole: role },
        });
        res.json({ success: true, user: cleanUser });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.delete("/users/:id", async (req, res) => {
    try {
        const deleted = await executeSafeSuperAdminUserMutation({
            req,
            actingUser: req.user,
            targetUserId: req.params.id,
            operation: "delete",
            mutate: async ({ target, session }) => {
                await User.deleteOne({ _id: target._id }, session ? { session } : undefined);
                return { _id: target._id, email: target.email, previousRole: target.role };
            },
        });
        await logAudit({
            req,
            action: "admin.user_delete",
            resourceType: "user",
            resourceId: deleted._id,
            metadata: { email: deleted.email, previousRole: deleted.previousRole },
        });
        res.json({ success: true, deletedUserId: deleted._id });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

// ─── Manual Quota Management Center (Separate from Payment Subscriptions) ───
router.get("/users/:id/adjustments", async (req, res) => {
    try {
        const user = await User.findById(req.params.id).select("_id workspace").lean();
        if (!user) return res.status(404).json({ success: false, message: "User not found." });
        const ownerId = resolveWorkspaceOwnerId(user);
        const [adjustments, entitlements] = await Promise.all([
            QuotaAdjustment.find({ workspaceOwnerId: ownerId }).sort({ createdAt: -1 }).limit(50).lean(),
            getUsageSummary(ownerId),
        ]);
        res.json({ success: true, workspaceOwnerId: ownerId, adjustments, entitlements });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/users/:id/adjustments", async (req, res) => {
    try {
        const user = await User.findById(req.params.id).select("_id email workspace").lean();
        if (!user) return res.status(404).json({ success: false, message: "User not found." });
        const ownerId = resolveWorkspaceOwnerId(user);

        const {
            category,
            period = "monthly",
            adjustmentType,
            amount = 0,
            startsAt,
            expiresAt = null,
            reason,
        } = req.body || {};

        const result = await applyManualQuotaAdjustment({
            workspaceOwnerId: ownerId,
            targetUserId: user._id,
            targetEmail: user.email,
            category,
            period,
            adjustmentType,
            amount,
            startsAt,
            expiresAt,
            reason,
            actingAdminId: req.user._id,
            actingAdminEmail: req.user.email,
        });

        await logAudit({
            req,
            action: `admin.quota_adjustment_${adjustmentType}`,
            resourceType: "quota_adjustment",
            resourceId: result.adjustment._id,
            workspaceOwnerId: ownerId,
            metadata: { category, period, adjustmentType, amount, reason, previousEntitlement: result.adjustment.previousEntitlement, newEntitlement: result.adjustment.newEntitlement },
        });

        res.status(201).json({ success: true, adjustment: result.adjustment, entitlements: result.entitlements });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

router.delete("/adjustments/:adjId", async (req, res) => {
    try {
        const adj = await QuotaAdjustment.findById(req.params.adjId);
        if (!adj) return res.status(404).json({ success: false, message: "Adjustment not found." });
        adj.isActive = false;
        adj.revokedAt = new Date();
        adj.revokedBy = String(req.user._id);
        adj.revokeReason = String(req.body?.reason || "Revoked by Super Admin");
        await adj.save();
        await logAudit({
            req,
            action: "admin.quota_adjustment_revoked",
            resourceType: "quota_adjustment",
            resourceId: adj._id,
            workspaceOwnerId: adj.workspaceOwnerId,
            metadata: { reason: adj.revokeReason },
        });
        res.json({ success: true, adjustment: adj });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/users/:id/quota", async (req, res) => {
    try {
        const user = await User.findById(req.params.id).select("-password");
        if (!user) return res.status(404).json({ success: false, message: "User not found." });
        const ownerId = resolveWorkspaceOwnerId(user);
        const subscription = await setUserQuotaOverride(ownerId, req.body || {}, req.user._id);
        if (Array.isArray(req.body.allowedPlatforms) || Array.isArray(req.body.disabledPlatforms)) {
            await User.updateOne(
                { _id: user._id },
                {
                    $set: {
                        ...(Array.isArray(req.body.allowedPlatforms) ? { allowedPlatforms: req.body.allowedPlatforms } : {}),
                        ...(Array.isArray(req.body.disabledPlatforms) ? { disabledPlatforms: req.body.disabledPlatforms } : {}),
                    },
                }
            );
        }
        await logAudit({
            req,
            action: "admin.quota_override",
            resourceType: "subscription",
            resourceId: ownerId,
            metadata: req.body,
        });
        const usage = await getUsageSummary(ownerId);
        res.json({ success: true, subscription, usage });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/users/:id/quota/reset", async (req, res) => {
    try {
        const user = await User.findById(req.params.id).lean();
        if (!user) return res.status(404).json({ success: false, message: "User not found." });
        const ownerId = resolveWorkspaceOwnerId(user);
        const result = await resetWorkspaceUsage(ownerId);
        await logAudit({ req, action: "admin.quota_reset", resourceType: "subscription", resourceId: ownerId });
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ─── Workspaces & Manual Subscriptions (Strictly separated from fake payments) ─
router.get("/workspaces", async (_req, res) => {
    try {
        const workspaces = await Workspace.find({}).sort({ createdAt: -1 }).limit(100).lean();
        res.json({ success: true, workspaces });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/subscriptions", async (_req, res) => {
    try {
        const subs = await Subscription.find({}).sort({ updatedAt: -1 }).limit(200).lean();
        res.json({ success: true, subscriptions: subs });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/subscriptions/:workspaceOwnerId", async (req, res) => {
    try {
        const plan = String(req.body.plan || "").toLowerCase();
        const planDef = await getPlanDefinition(plan);
        if (!planDef) return res.status(400).json({ success: false, message: "Invalid plan." });

        const existing = await getOrCreateSubscription(req.params.workspaceOwnerId);
        const billingCycle = req.body.billingCycle || existing.billingCycle || "monthly";
        const months = BILLING_DURATIONS[billingCycle]?.months || 1;
        const startDate = req.body.currentPeriodStart ? new Date(req.body.currentPeriodStart) : new Date();
        const defaultEnd = new Date(startDate);
        defaultEnd.setUTCMonth(defaultEnd.getUTCMonth() + months);

        const nextStatus = req.body.status || (plan === "free" ? "free" : "manually_granted");
        const nextLimits = { ...(planDef.limits || {}), ...(req.body.limits || {}) };
        const nextFeatures = { ...(planDef.features || {}), ...(req.body.features || {}) };

        const update = {
            plan,
            limits: nextLimits,
            features: nextFeatures,
            status: nextStatus,
            billingCycle,
            renewalMode: req.body.renewalMode || "manual",
            subscriptionSource: "manual_admin",
            paymentProvider: existing.paymentProvider === "safepay" || existing.paymentProvider === "paddle" ? existing.paymentProvider : "manual",
            currentPeriodStart: startDate,
            currentPeriodEnd: req.body.currentPeriodEnd ? new Date(req.body.currentPeriodEnd) : defaultEnd,
            gracePeriodEndsAt: req.body.gracePeriodEndsAt ? new Date(req.body.gracePeriodEndsAt) : null,
            unlimitedPosts: typeof req.body.unlimitedPosts === "boolean" ? req.body.unlimitedPosts : Boolean(nextLimits.unlimitedPosts),
            unlimitedAi: typeof req.body.unlimitedAi === "boolean" ? req.body.unlimitedAi : Boolean(nextLimits.unlimitedAi),
            isComplimentary: req.body.isComplimentary !== undefined ? Boolean(req.body.isComplimentary) : true,
            grantedByAdmin: String(req.user._id),
            manualReason: req.body.manualReason ? String(req.body.manualReason).trim() : "Assigned by Super Admin",
            planSnapshot: buildPlanSnapshot({ ...planDef, limits: nextLimits, features: nextFeatures }, billingCycle, req.body.customPricePkr ?? null),
            lastSyncedAt: new Date(),
        };
        if (req.body.customPricePkr !== undefined && req.body.customPricePkr !== null && req.body.customPricePkr !== "") {
            update.customPricePkr = Number(req.body.customPricePkr);
            update.customPricingCents = update.customPricePkr * 100;
        }

        const sub = await Subscription.findOneAndUpdate(
            { workspaceOwnerId: req.params.workspaceOwnerId },
            {
                $set: update,
                $push: {
                    statusHistory: {
                        fromStatus: existing.status,
                        toStatus: nextStatus,
                        reason: update.manualReason,
                        actorUserId: String(req.user._id),
                    },
                },
            },
            { upsert: true, new: true }
        );
        await logAudit({
            req,
            action: "admin.subscription_update",
            resourceType: "subscription",
            resourceId: req.params.workspaceOwnerId,
            metadata: { plan, status: nextStatus, billingCycle, reason: update.manualReason },
        });
        res.json({ success: true, subscription: sub });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ─── Configurable Plans & Feature Entitlements ──────────────────────────────
router.get("/plans", async (_req, res) => {
    try {
        await seedDefaultPlans();
        const plans = await getAllPlans({ includeInactive: true });
        res.json({ success: true, plans });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/plans", async (req, res) => {
    try {
        const id = String(req.body.id || req.body.name || "").toLowerCase().replace(/[^a-z0-9_-]/g, "");
        if (!id) return res.status(400).json({ success: false, message: "Plan id is required." });
        const plan = await Plan.findOneAndUpdate(
            { id },
            { $set: { ...req.body, id } },
            { upsert: true, new: true }
        );
        await logAudit({ req, action: "admin.plan_upsert", resourceType: "plan", resourceId: id });
        res.json({ success: true, plan });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/plans/:id", async (req, res) => {
    try {
        const plan = await Plan.findOneAndUpdate({ id: req.params.id }, { $set: req.body }, { new: true });
        if (!plan) return res.status(404).json({ success: false, message: "Plan not found." });
        await logAudit({ req, action: "admin.plan_update", resourceType: "plan", resourceId: req.params.id });
        res.json({ success: true, plan });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ─── Custom Roles & Permissions CRUD ────────────────────────────────────────
router.get("/roles", async (_req, res) => {
    try {
        const roles = await Role.find({}).sort({ createdAt: -1 }).lean();
        res.json({ success: true, roles, availablePermissions: PERMISSIONS, workspaceRoles: WORKSPACE_ROLES });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/roles", async (req, res) => {
    try {
        const name = String(req.body.name || "").trim();
        const slug = String(req.body.slug || name).toLowerCase().replace(/[^a-z0-9_-]/g, "-");
        if (!name || !slug) return res.status(400).json({ success: false, message: "Role name is required." });
        const role = await Role.create({
            name,
            slug,
            description: req.body.description || "",
            scope: req.body.scope || "organization",
            workspaceOwnerId: req.body.workspaceOwnerId || null,
            permissions: Array.isArray(req.body.permissions) ? req.body.permissions : [],
            restrictedFeatures: Array.isArray(req.body.restrictedFeatures) ? req.body.restrictedFeatures : [],
            createdBy: String(req.user._id),
        });
        await logAudit({ req, action: "admin.role_create", resourceType: "role", resourceId: role._id, metadata: { name, slug } });
        res.status(201).json({ success: true, role });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/roles/:id", async (req, res) => {
    try {
        const role = await Role.findByIdAndUpdate(req.params.id, { $set: req.body }, { new: true });
        if (!role) return res.status(404).json({ success: false, message: "Role not found." });
        await logAudit({ req, action: "admin.role_update", resourceType: "role", resourceId: role._id });
        res.json({ success: true, role });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.delete("/roles/:id", async (req, res) => {
    try {
        const role = await Role.findById(req.params.id);
        if (!role) return res.status(404).json({ success: false, message: "Role not found." });
        if (role.isSystem) return res.status(400).json({ success: false, message: "System roles cannot be deleted." });
        await User.updateMany({ customRoleId: role._id }, { $set: { customRoleId: null } });
        await Role.deleteOne({ _id: role._id });
        await logAudit({ req, action: "admin.role_delete", resourceType: "role", resourceId: role._id });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ─── Payments, Invoices, Refunds, Coupons & Usage Analytics ─────────────────
router.get("/payments", async (req, res) => {
    try {
        const filter = {};
        if (req.query.status) filter.status = String(req.query.status);
        if (req.query.provider) filter.provider = String(req.query.provider);
        const payments = await Payment.find(filter).sort({ createdAt: -1 }).limit(100).lean();
        res.json({ success: true, payments });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/payments/:id/refund", async (req, res) => {
    try {
        const payment = await Payment.findById(req.params.id);
        if (!payment) return res.status(404).json({ success: false, message: "Payment record not found." });
        if (payment.status !== "paid") {
            return res.status(400).json({ success: false, message: "Only paid transactions can be marked refunded." });
        }
        const reason = String(req.body?.reason || "Refund recorded by Super Admin").trim();
        const refundAmountPkr = Number(req.body?.amountPkr ?? payment.amountPkr ?? 0);
        const isPartial = refundAmountPkr > 0 && refundAmountPkr < (payment.amountPkr || 0);

        payment.status = isPartial ? "partially_refunded" : "refunded";
        payment.refundStatus = "refunded";
        payment.refundAmountPkr = refundAmountPkr;
        payment.refundReason = reason;
        payment.refundedAt = new Date();
        await payment.save();

        if (payment.invoiceNumber) {
            await Invoice.updateOne({ invoiceNumber: payment.invoiceNumber }, { $set: { status: "refunded" } }).catch(() => {});
        }
        await logAudit({
            req,
            action: "admin.payment_refund",
            resourceType: "payment",
            resourceId: payment._id,
            workspaceOwnerId: payment.workspaceOwnerId,
            metadata: { refundAmountPkr, reason },
        });
        res.json({ success: true, payment });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/invoices", async (req, res) => {
    try {
        const filter = {};
        if (req.query.status) filter.status = String(req.query.status);
        const invoices = await Invoice.find(filter).sort({ createdAt: -1 }).limit(150).lean();
        res.json({ success: true, invoices });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/usage-analytics", async (_req, res) => {
    try {
        const [byCategory, bySource, recentLedger, recentAdjustments] = await Promise.all([
            UsageLedger.aggregate([
                { $group: { _id: { category: "$category", status: "$status" }, amount: { $sum: "$amount" }, count: { $sum: 1 } } },
            ]),
            UsageLedger.aggregate([
                { $match: { status: "consumed" } },
                { $group: { _id: "$source", amount: { $sum: "$amount" }, count: { $sum: 1 } } },
            ]),
            UsageLedger.find({}).sort({ createdAt: -1 }).limit(60).lean(),
            QuotaAdjustment.find({}).sort({ createdAt: -1 }).limit(40).lean(),
        ]);
        res.json({ success: true, byCategory, bySource, recentLedger, recentAdjustments });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/coupons", async (_req, res) => {
    try {
        const coupons = await Coupon.find({}).sort({ createdAt: -1 }).lean();
        res.json({ success: true, coupons });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/coupons", async (req, res) => {
    try {
        const coupon = await Coupon.create({
            ...req.body,
            code: String(req.body.code || "").toUpperCase().trim(),
            createdBy: String(req.user._id),
        });
        await logAudit({ req, action: "admin.coupon_create", resourceType: "coupon", resourceId: coupon.code });
        res.status(201).json({ success: true, coupon });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/coupons/:id", async (req, res) => {
    try {
        const coupon = await Coupon.findByIdAndUpdate(req.params.id, { $set: req.body }, { new: true });
        if (!coupon) return res.status(404).json({ success: false, message: "Coupon not found." });
        await logAudit({ req, action: "admin.coupon_update", resourceType: "coupon", resourceId: coupon.code });
        res.json({ success: true, coupon });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.delete("/coupons/:id", async (req, res) => {
    try {
        const c = await Coupon.findByIdAndDelete(req.params.id);
        if (c) await logAudit({ req, action: "admin.coupon_delete", resourceType: "coupon", resourceId: c.code });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/publishing-logs", async (req, res) => {
    try {
        const filter = {};
        if (req.query.platform) filter.platform = String(req.query.platform);
        if (req.query.status) filter.status = String(req.query.status);
        const logs = await PublishingLog.find(filter).sort({ createdAt: -1 }).limit(150).lean();
        res.json({ success: true, logs });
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

router.get("/queue-health", async (_req, res) => {
    try {
        const [scheduled, pending, processing, published, failed, needsAction, recentFailures] = await Promise.all([
            ScheduledPost.countDocuments({ status: "scheduled" }),
            ScheduledPost.countDocuments({ status: "pending" }),
            ScheduledPost.countDocuments({ status: "processing" }),
            ScheduledPost.countDocuments({ status: "published" }),
            ScheduledPost.countDocuments({ status: "failed" }),
            ScheduledPost.countDocuments({ status: "needs_action" }),
            ScheduledPost.find({ status: { $in: ["failed", "needs_action", "pending"] }, lastError: { $ne: null } })
                .sort({ updatedAt: -1 })
                .limit(20)
                .select("platform status lastError scheduledAt updatedAt retryCount")
                .lean(),
        ]);
        res.json({
            success: true,
            queue: { scheduled, pending, processing, published, failed, needsAction },
            recentFailures,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/workspaces/:id/owner", async (req, res) => {
    try {
        const newOwnerId = String(req.body?.ownerId || "").trim();
        if (!newOwnerId) return res.status(400).json({ success: false, message: "ownerId is required." });
        const owner = await User.findById(newOwnerId).select("_id name email");
        if (!owner) return res.status(404).json({ success: false, message: "Target owner user not found." });
        const workspace = await Workspace.findByIdAndUpdate(
            req.params.id,
            { $set: { ownerId: owner._id } },
            { new: true }
        );
        if (!workspace) return res.status(404).json({ success: false, message: "Workspace not found." });
        await User.findByIdAndUpdate(owner._id, {
            $set: { "workspace.owner": owner._id.toString(), "workspace.name": workspace.name },
        });
        await logAudit({
            req,
            action: "admin.workspace_owner_transfer",
            resourceType: "workspace",
            resourceId: workspace._id,
            metadata: { newOwnerId: owner._id.toString(), email: owner.email },
        });
        res.json({ success: true, workspace });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/platforms", getPlatforms);
router.patch("/platforms/:platform/status", updatePlatformStatus);

export default router;
