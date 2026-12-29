import Subscription from "../models/subscription.model.js";
import UsageCounter from "../models/usageCounter.model.js";
import Plan from "../models/plan.model.js";

export const PLAN_CATALOG = Object.freeze({
    free: {
        id: "free",
        name: "Free",
        tier: "free",
        priceMonthlyCents: 0,
        priceYearlyCents: 0,
        limits: {
            postsPerMonth: 30,
            dailyPosts: 5,
            weeklyPosts: 15,
            aiCallsPerMonth: 100,
            socialAccounts: 5,
            teamMembers: 2,
            storageMb: 500,
            scheduledPosts: 30,
            automations: 2,
        },
    },
    starter: {
        id: "starter",
        name: "Starter",
        tier: "starter",
        priceMonthlyCents: 1900,
        priceYearlyCents: 19000,
        limits: {
            postsPerMonth: 150,
            dailyPosts: 20,
            weeklyPosts: 60,
            aiCallsPerMonth: 500,
            socialAccounts: 8,
            teamMembers: 3,
            storageMb: 2048,
            scheduledPosts: 150,
            automations: 5,
        },
    },
    pro: {
        id: "pro",
        name: "Pro",
        tier: "pro",
        priceMonthlyCents: 2900,
        priceYearlyCents: 29000,
        limits: {
            postsPerMonth: 500,
            dailyPosts: 50,
            weeklyPosts: 200,
            aiCallsPerMonth: 2000,
            socialAccounts: 15,
            teamMembers: 5,
            storageMb: 5120,
            scheduledPosts: 500,
            automations: 15,
        },
    },
    business: {
        id: "business",
        name: "Business",
        tier: "business",
        priceMonthlyCents: 4900,
        priceYearlyCents: 49000,
        limits: {
            postsPerMonth: 2000,
            dailyPosts: 150,
            weeklyPosts: 700,
            aiCallsPerMonth: 10000,
            socialAccounts: 35,
            teamMembers: 15,
            storageMb: 25600,
            scheduledPosts: 2000,
            automations: 50,
        },
    },
    agency: {
        id: "agency",
        name: "Agency",
        tier: "pro",
        priceMonthlyCents: 9900,
        priceYearlyCents: 99000,
        limits: {
            postsPerMonth: 5000,
            dailyPosts: null,
            weeklyPosts: null,
            aiCallsPerMonth: 25000,
            socialAccounts: 60,
            teamMembers: 30,
            storageMb: 51200,
            scheduledPosts: 5000,
            automations: 100,
        },
    },
    enterprise: {
        id: "enterprise",
        name: "Enterprise",
        tier: "enterprise",
        priceMonthlyCents: 29900,
        priceYearlyCents: 299000,
        limits: {
            postsPerMonth: 100000,
            dailyPosts: null,
            weeklyPosts: null,
            aiCallsPerMonth: 500000,
            socialAccounts: 500,
            teamMembers: 500,
            storageMb: 512000,
            scheduledPosts: 100000,
            automations: 1000,
        },
    },
});

export function getCurrentPeriodKey(date = new Date()) {
    const y = date.getUTCFullYear();
    const m = String(date.getUTCMonth() + 1).padStart(2, "0");
    return `${y}-${m}`;
}

export function getCurrentDayKey(date = new Date()) {
    return date.toISOString().slice(0, 10);
}

export function getCurrentWeekKey(date = new Date()) {
    const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
    const dayNum = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
    return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

export async function seedDefaultPlans() {
    for (const [idx, plan] of Object.values(PLAN_CATALOG).entries()) {
        await Plan.updateOne(
            { id: plan.id },
            {
                $setOnInsert: {
                    ...plan,
                    sortOrder: idx,
                    isActive: true,
                    isPublic: true,
                },
            },
            { upsert: true }
        ).catch(() => {});
    }
}

export async function getAllPlans({ includeInactive = false } = {}) {
    const filter = includeInactive ? {} : { isActive: true };
    const dbPlans = await Plan.find(filter).sort({ sortOrder: 1, priceMonthlyCents: 1 }).lean().catch(() => []);
    if (dbPlans.length > 0) return dbPlans;
    return Object.values(PLAN_CATALOG);
}

export async function getPlanDefinition(planId) {
    const key = String(planId || "free").toLowerCase();
    const dbPlan = await Plan.findOne({ id: key }).lean().catch(() => null);
    if (dbPlan) return dbPlan;
    return PLAN_CATALOG[key] || PLAN_CATALOG.free;
}

export async function getOrCreateSubscription(workspaceOwnerId) {
    const ownerKey = String(workspaceOwnerId);
    let sub = await Subscription.findOne({ workspaceOwnerId: ownerKey });
    if (!sub) {
        sub = await Subscription.create({
            workspaceOwnerId: ownerKey,
            plan: "free",
            status: "active",
            limits: PLAN_CATALOG.free.limits,
        });
    }
    return sub;
}

const METRIC_TO_LIMIT = {
    ai_calls: "aiCallsPerMonth",
    posts_published: "postsPerMonth",
    media_bytes: "storageMb",
};

async function reserveCounter(workspaceOwnerId, periodKey, metric, limit, amount) {
    if (typeof limit !== "number" || limit <= 0) {
        const doc = await UsageCounter.findOneAndUpdate(
            { workspaceOwnerId, periodKey, metric },
            { $inc: { count: amount } },
            { upsert: true, new: true }
        );
        return { allowed: true, used: doc.count, limit: null, remaining: null };
    }

    await UsageCounter.updateOne(
        { workspaceOwnerId, periodKey, metric },
        { $setOnInsert: { count: 0 } },
        { upsert: true }
    );

    const updated = await UsageCounter.findOneAndUpdate(
        { workspaceOwnerId, periodKey, metric, count: { $lte: limit - amount } },
        { $inc: { count: amount } },
        { new: true }
    );

    if (!updated) {
        const current = await UsageCounter.findOne({ workspaceOwnerId, periodKey, metric }).lean();
        return {
            allowed: false,
            used: current?.count || 0,
            limit,
            remaining: Math.max(0, limit - (current?.count || 0)),
        };
    }

    return {
        allowed: true,
        used: updated.count,
        limit,
        remaining: Math.max(0, limit - updated.count),
    };
}

/**
 * Atomic quota reservation & enforcement.
 * Supports:
 * - Genuine unlimited posting (sub.unlimitedPosts === true) and unlimited AI (sub.unlimitedAi === true)
 * - Monthly, weekly, and daily posting limits
 * - Per-platform posting limits
 */
export async function consumeQuota(workspaceOwnerId, metric, amount = 1, options = {}) {
    const ownerKey = String(workspaceOwnerId);
    const periodKey = getCurrentPeriodKey();
    const sub = await getOrCreateSubscription(ownerKey);

    if (metric === "posts_published" && sub.unlimitedPosts) {
        const doc = await UsageCounter.findOneAndUpdate(
            { workspaceOwnerId: ownerKey, periodKey, metric },
            { $inc: { count: amount } },
            { upsert: true, new: true }
        );
        return { allowed: true, unlimited: true, used: doc.count, limit: null, remaining: null };
    }

    if (metric === "ai_calls" && sub.unlimitedAi) {
        const doc = await UsageCounter.findOneAndUpdate(
            { workspaceOwnerId: ownerKey, periodKey, metric },
            { $inc: { count: amount } },
            { upsert: true, new: true }
        );
        return { allowed: true, unlimited: true, used: doc.count, limit: null, remaining: null };
    }

    // Check daily & weekly posting caps before monthly cap if configured
    if (metric === "posts_published") {
        const dailyLimit = sub.limits?.dailyPosts;
        if (typeof dailyLimit === "number" && dailyLimit > 0) {
            const dailyRes = await reserveCounter(ownerKey, getCurrentDayKey(), "posts_published_daily", dailyLimit, amount);
            if (!dailyRes.allowed) {
                return { ...dailyRes, window: "daily" };
            }
        }
        const weeklyLimit = sub.limits?.weeklyPosts;
        if (typeof weeklyLimit === "number" && weeklyLimit > 0) {
            const weeklyRes = await reserveCounter(ownerKey, getCurrentWeekKey(), "posts_published_weekly", weeklyLimit, amount);
            if (!weeklyRes.allowed) {
                return { ...weeklyRes, window: "weekly" };
            }
        }
        const platform = options.platform ? String(options.platform).toLowerCase() : null;
        if (platform && sub.platformLimits && typeof sub.platformLimits[platform] === "number" && sub.platformLimits[platform] > 0) {
            const platRes = await reserveCounter(ownerKey, periodKey, `posts_published_${platform}`, sub.platformLimits[platform], amount);
            if (!platRes.allowed) {
                return { ...platRes, window: `platform:${platform}` };
            }
        }
    }

    const limitKey = METRIC_TO_LIMIT[metric];
    let limit = limitKey ? sub.limits?.[limitKey] : null;
    if (metric === "media_bytes" && typeof limit === "number") {
        limit = limit * 1024 * 1024;
    }

    return reserveCounter(ownerKey, periodKey, metric, limit, amount);
}

export async function isPlatformAllowedForWorkspace(workspaceOwnerId, platform) {
    const plat = String(platform || "").toLowerCase();
    const sub = await getOrCreateSubscription(workspaceOwnerId);
    if (Array.isArray(sub.disabledPlatforms) && sub.disabledPlatforms.includes(plat)) {
        return { allowed: false, reason: `Platform "${plat}" is disabled for this workspace by administrator.` };
    }
    if (Array.isArray(sub.allowedPlatforms) && sub.allowedPlatforms.length > 0 && !sub.allowedPlatforms.includes(plat)) {
        return { allowed: false, reason: `Platform "${plat}" is not included in this workspace's allowed platforms.` };
    }
    return { allowed: true };
}

export async function setUserQuotaOverride(workspaceOwnerId, overrides = {}, adminUserId = null) {
    const sub = await getOrCreateSubscription(workspaceOwnerId);
    const setFields = { lastSyncedAt: new Date() };
    if (adminUserId) setFields.grantedByAdmin = String(adminUserId);
    if (typeof overrides.unlimitedPosts === "boolean") setFields.unlimitedPosts = overrides.unlimitedPosts;
    if (typeof overrides.unlimitedAi === "boolean") setFields.unlimitedAi = overrides.unlimitedAi;
    if (Array.isArray(overrides.allowedPlatforms)) setFields.allowedPlatforms = overrides.allowedPlatforms;
    if (Array.isArray(overrides.disabledPlatforms)) setFields.disabledPlatforms = overrides.disabledPlatforms;
    if (overrides.platformLimits && typeof overrides.platformLimits === "object") {
        setFields.platformLimits = { ...(sub.platformLimits || {}), ...overrides.platformLimits };
    }
    if (overrides.limits && typeof overrides.limits === "object") {
        for (const [k, v] of Object.entries(overrides.limits)) {
            if (v === null || typeof v === "number") {
                setFields[`limits.${k}`] = v;
            }
        }
    }
    if (typeof overrides.isComplimentary === "boolean") setFields.isComplimentary = overrides.isComplimentary;
    if (overrides.currentPeriodEnd) setFields.currentPeriodEnd = new Date(overrides.currentPeriodEnd);

    return Subscription.findOneAndUpdate(
        { workspaceOwnerId: String(workspaceOwnerId) },
        { $set: setFields },
        { new: true }
    );
}

export async function resetWorkspaceUsage(workspaceOwnerId) {
    const ownerKey = String(workspaceOwnerId);
    const periodKey = getCurrentPeriodKey();
    await UsageCounter.deleteMany({
        workspaceOwnerId: ownerKey,
        periodKey: { $in: [periodKey, getCurrentDayKey(), getCurrentWeekKey()] },
    });
    return { reset: true, periodKey };
}

export async function getUsageSummary(workspaceOwnerId) {
    const ownerKey = String(workspaceOwnerId);
    const periodKey = getCurrentPeriodKey();
    const [sub, counters] = await Promise.all([
        getOrCreateSubscription(ownerKey),
        UsageCounter.find({
            workspaceOwnerId: ownerKey,
            periodKey: { $in: [periodKey, getCurrentDayKey(), getCurrentWeekKey()] },
        }).lean(),
    ]);
    const map = Object.fromEntries(counters.map((c) => [c.metric, c.count]));
    return {
        periodKey,
        plan: sub.plan,
        status: sub.status,
        unlimitedPosts: Boolean(sub.unlimitedPosts),
        unlimitedAi: Boolean(sub.unlimitedAi),
        isComplimentary: Boolean(sub.isComplimentary),
        allowedPlatforms: sub.allowedPlatforms || [],
        disabledPlatforms: sub.disabledPlatforms || [],
        limits: sub.limits,
        usage: {
            aiCalls: map.ai_calls || 0,
            postsPublished: map.posts_published || 0,
            postsPublishedDaily: map.posts_published_daily || 0,
            postsPublishedWeekly: map.posts_published_weekly || 0,
            mediaBytes: map.media_bytes || 0,
        },
    };
}
