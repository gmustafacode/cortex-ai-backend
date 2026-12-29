import Subscription from "../models/subscription.model.js";
import UsageCounter from "../models/usageCounter.model.js";

export const PLAN_CATALOG = Object.freeze({
    free: {
        id: "free",
        name: "Free",
        priceMonthlyCents: 0,
        priceYearlyCents: 0,
        limits: { postsPerMonth: 30, aiCallsPerMonth: 100, socialAccounts: 4, teamMembers: 2, storageMb: 500 },
    },
    pro: {
        id: "pro",
        name: "Pro",
        priceMonthlyCents: 2900,
        priceYearlyCents: 29000,
        limits: { postsPerMonth: 300, aiCallsPerMonth: 1500, socialAccounts: 10, teamMembers: 5, storageMb: 5120 },
    },
    agency: {
        id: "agency",
        name: "Agency",
        priceMonthlyCents: 9900,
        priceYearlyCents: 99000,
        limits: { postsPerMonth: 2000, aiCallsPerMonth: 10000, socialAccounts: 50, teamMembers: 25, storageMb: 51200 },
    },
    enterprise: {
        id: "enterprise",
        name: "Enterprise",
        priceMonthlyCents: 29900,
        priceYearlyCents: 299000,
        limits: { postsPerMonth: 100000, aiCallsPerMonth: 500000, socialAccounts: 500, teamMembers: 500, storageMb: 512000 },
    },
});

export function getCurrentPeriodKey(date = new Date()) {
    const y = date.getUTCFullYear();
    const m = String(date.getUTCMonth() + 1).padStart(2, "0");
    return `${y}-${m}`;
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

/**
 * Atomic quota reservation & enforcement.
 * Uses conditional MongoDB findOneAndUpdate so concurrent requests cannot bypass plan limits.
 */
export async function consumeQuota(workspaceOwnerId, metric, amount = 1) {
    const ownerKey = String(workspaceOwnerId);
    const periodKey = getCurrentPeriodKey();
    const sub = await getOrCreateSubscription(ownerKey);

    const limitKey = METRIC_TO_LIMIT[metric];
    let limit = limitKey ? sub.limits?.[limitKey] : null;
    if (metric === "media_bytes" && typeof limit === "number") {
        limit = limit * 1024 * 1024;
    }

    if (typeof limit !== "number" || limit <= 0) {
        const doc = await UsageCounter.findOneAndUpdate(
            { workspaceOwnerId: ownerKey, periodKey, metric },
            { $inc: { count: amount } },
            { upsert: true, new: true }
        );
        return { allowed: true, used: doc.count, limit: null, remaining: null };
    }

    // Ensure doc exists
    await UsageCounter.updateOne(
        { workspaceOwnerId: ownerKey, periodKey, metric },
        { $setOnInsert: { count: 0 } },
        { upsert: true }
    );

    const updated = await UsageCounter.findOneAndUpdate(
        {
            workspaceOwnerId: ownerKey,
            periodKey,
            metric,
            count: { $lte: limit - amount },
        },
        { $inc: { count: amount } },
        { new: true }
    );

    if (!updated) {
        const current = await UsageCounter.findOne({ workspaceOwnerId: ownerKey, periodKey, metric }).lean();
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

export async function getUsageSummary(workspaceOwnerId) {
    const ownerKey = String(workspaceOwnerId);
    const periodKey = getCurrentPeriodKey();
    const [sub, counters] = await Promise.all([
        getOrCreateSubscription(ownerKey),
        UsageCounter.find({ workspaceOwnerId: ownerKey, periodKey }).lean(),
    ]);
    const map = Object.fromEntries(counters.map((c) => [c.metric, c.count]));
    return {
        periodKey,
        plan: sub.plan,
        status: sub.status,
        limits: sub.limits,
        usage: {
            aiCalls: map.ai_calls || 0,
            postsPublished: map.posts_published || 0,
            mediaBytes: map.media_bytes || 0,
        },
    };
}
