import Subscription from "../models/subscription.model.js";
import UsageCounter from "../models/usageCounter.model.js";
import UsageLedger from "../models/usageLedger.model.js";
import QuotaAdjustment from "../models/quotaAdjustment.model.js";
import Plan from "../models/plan.model.js";
import SocialAccount from "../models/socialAccount.model.js";
import TeamMember from "../models/teamMember.model.js";
import { getLocalDateTimeParts, normalizeTimeZone, zonedLocalToUtc } from "../utils/timezone.js";
import {
    PLAN_CATALOG,
    BILLING_DURATIONS,
    AI_CREDIT_COSTS,
    DEFAULT_BILLING_TIMEZONE,
    SUPPORTED_CORE_PLATFORM_IDS,
    getAiCreditCost,
    calculateBillingPrice,
    buildPlanSnapshot,
} from "../config/pricing.config.js";

export { PLAN_CATALOG, BILLING_DURATIONS, AI_CREDIT_COSTS, getAiCreditCost, calculateBillingPrice };

const CATEGORY_TO_LIMIT_KEYS = {
    posts: {
        daily: "dailyPosts",
        weekly: "weeklyPosts",
        monthly: "postsPerMonth",
        yearly: "yearlyPosts",
    },
    ai_credits: {
        daily: "dailyAiCredits",
        weekly: "weeklyAiCredits",
        monthly: "aiCallsPerMonth",
        yearly: "yearlyAiCredits",
    },
    api_calls: {
        daily: "dailyApiCalls",
        weekly: "weeklyApiCalls",
        monthly: "monthlyApiCalls",
        yearly: "yearlyApiCalls",
    },
    social_accounts: { custom: "socialAccounts", monthly: "socialAccounts" },
    team_seats: { custom: "teamMembers", monthly: "teamMembers" },
    storage_mb: { custom: "storageMb", monthly: "storageMb" },
    automations: { custom: "automations", monthly: "automations" },
};

// In-process async mutex per workspace for multi-window atomic coordination
const workspaceLocks = new Map();
async function withWorkspaceLock(key, fn) {
    const k = String(key);
    const prev = workspaceLocks.get(k) || Promise.resolve();
    let release;
    const next = new Promise((r) => {
        release = r;
    });
    workspaceLocks.set(k, prev.then(() => next, () => next));
    await prev.catch(() => {});
    try {
        return await fn();
    } finally {
        release();
        if (workspaceLocks.get(k) === next) {
            workspaceLocks.delete(k);
        }
    }
}

/**
 * Backward-compatible day/week/month helpers + timezone-aware billing-cycle reset keys.
 */
export function getCurrentPeriodKey(date = new Date(), timeZone = DEFAULT_BILLING_TIMEZONE) {
    const parts = getLocalDateTimeParts(date, normalizeTimeZone(timeZone, DEFAULT_BILLING_TIMEZONE));
    if (!parts) return date.toISOString().slice(0, 7);
    return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}`;
}

export function getCurrentDayKey(date = new Date(), timeZone = DEFAULT_BILLING_TIMEZONE) {
    const tz = normalizeTimeZone(timeZone, DEFAULT_BILLING_TIMEZONE);
    const parts = getLocalDateTimeParts(date, tz);
    return parts ? parts.date : date.toISOString().slice(0, 10);
}

/**
 * Weekly window starts on Monday in the configured IANA timezone.
 */
export function getCurrentWeekKey(date = new Date(), timeZone = DEFAULT_BILLING_TIMEZONE) {
    const tz = normalizeTimeZone(timeZone, DEFAULT_BILLING_TIMEZONE);
    const parts = getLocalDateTimeParts(date, tz);
    const wall = parts
        ? new Date(Date.UTC(parts.year, parts.month - 1, parts.day))
        : new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));

    // Monday = 1 .. Sunday = 7
    const dayOfWeek = wall.getUTCDay() === 0 ? 7 : wall.getUTCDay();
    const monday = new Date(wall.getTime());
    monday.setUTCDate(monday.getUTCDate() - (dayOfWeek - 1));

    // ISO week number for backward compatibility + exact Monday marker
    const yearStart = new Date(Date.UTC(monday.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil(((monday - yearStart) / 86400000 + 1) / 7);
    return `${monday.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

/**
 * Clamps day-of-month to valid days in target month (handles 31st -> Feb 28/29 leap years).
 */
function addMonthsAnchored(year, month, day, monthsToAdd) {
    const zeroBasedMonth = (month - 1) + monthsToAdd;
    const targetYear = year + Math.floor(zeroBasedMonth / 12);
    const targetMonth = ((zeroBasedMonth % 12) + 12) % 12 + 1;
    const maxDayInMonth = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
    return {
        year: targetYear,
        month: targetMonth,
        day: Math.min(day, maxDayInMonth),
    };
}

/**
 * Computes exact active period keys & UTC reset timestamps for a workspace
 * respecting local timezone, Monday week start, billing anniversary date,
 * leap years, and DST transitions.
 */
export function computeQuotaWindows(subscription, now = new Date()) {
    const tz = normalizeTimeZone(subscription?.timezone, DEFAULT_BILLING_TIMEZONE);
    const localNow = getLocalDateTimeParts(now, tz);
    const pad2 = (n) => String(n).padStart(2, "0");

    // 1. Daily window & next local midnight reset
    const dayKey = localNow.date;
    const tomorrowWall = new Date(Date.UTC(localNow.year, localNow.month - 1, localNow.day + 1));
    const tomorrowStr = `${tomorrowWall.getUTCFullYear()}-${pad2(tomorrowWall.getUTCMonth() + 1)}-${pad2(tomorrowWall.getUTCDate())}T00:00`;
    const dailyResetUtc = zonedLocalToUtc(tomorrowStr, tz).utcDate;

    // 2. Weekly window (starts Monday 00:00 local) & next Monday reset
    const wallToday = new Date(Date.UTC(localNow.year, localNow.month - 1, localNow.day));
    const dow = wallToday.getUTCDay() === 0 ? 7 : wallToday.getUTCDay();
    const mondayWall = new Date(wallToday.getTime());
    mondayWall.setUTCDate(mondayWall.getUTCDate() - (dow - 1));
    const nextMondayWall = new Date(mondayWall.getTime());
    nextMondayWall.setUTCDate(nextMondayWall.getUTCDate() + 7);
    const weekMondayStr = `${mondayWall.getUTCFullYear()}-${pad2(mondayWall.getUTCMonth() + 1)}-${pad2(mondayWall.getUTCDate())}`;
    const nextMondayStr = `${nextMondayWall.getUTCFullYear()}-${pad2(nextMondayWall.getUTCMonth() + 1)}-${pad2(nextMondayWall.getUTCDate())}T00:00`;
    const weekKey = `week:${weekMondayStr}`;
    const weeklyResetUtc = zonedLocalToUtc(nextMondayStr, tz).utcDate;

    // 3. Monthly anniversary window
    const anchorDate = subscription?.billingAnchorDate || subscription?.currentPeriodStart || subscription?.createdAt || now;
    const anchorLocal = getLocalDateTimeParts(new Date(anchorDate), tz) || localNow;
    const anchorDay = anchorLocal.day;

    // Determine the anniversary month cycle containing `now`
    const maxDayThisMonth = new Date(Date.UTC(localNow.year, localNow.month, 0)).getUTCDate();
    const effectiveDayThisMonth = Math.min(anchorDay, maxDayThisMonth);
    const cycleStartYmd = localNow.day >= effectiveDayThisMonth
        ? { year: localNow.year, month: localNow.month, day: effectiveDayThisMonth }
        : addMonthsAnchored(localNow.year, localNow.month, anchorDay, -1);
    const nextCycleYmd = addMonthsAnchored(cycleStartYmd.year, cycleStartYmd.month, anchorDay, 1);

    const monthStartStr = `${cycleStartYmd.year}-${pad2(cycleStartYmd.month)}-${pad2(cycleStartYmd.day)}`;
    const nextMonthStr = `${nextCycleYmd.year}-${pad2(nextCycleYmd.month)}-${pad2(nextCycleYmd.day)}T00:00`;
    const monthKey = `cycle:${monthStartStr}`;
    const monthlyResetUtc = zonedLocalToUtc(nextMonthStr, tz).utcDate;

    // 4. Yearly window anchored to annual cycle anniversary
    const yearCycleContainsNow = (localNow.month > anchorLocal.month) ||
        (localNow.month === anchorLocal.month && localNow.day >= Math.min(anchorLocal.day, new Date(Date.UTC(localNow.year, anchorLocal.month, 0)).getUTCDate()));
    const annualStartYear = yearCycleContainsNow ? localNow.year : localNow.year - 1;
    const annualMaxDay = new Date(Date.UTC(annualStartYear, anchorLocal.month, 0)).getUTCDate();
    const annualNextMaxDay = new Date(Date.UTC(annualStartYear + 1, anchorLocal.month, 0)).getUTCDate();

    const yearStartStr = `${annualStartYear}-${pad2(anchorLocal.month)}-${pad2(Math.min(anchorLocal.day, annualMaxDay))}`;
    const nextYearStr = `${annualStartYear + 1}-${pad2(anchorLocal.month)}-${pad2(Math.min(anchorLocal.day, annualNextMaxDay))}T00:00`;
    const yearKey = `year:${yearStartStr}`;
    const yearlyResetUtc = zonedLocalToUtc(nextYearStr, tz).utcDate;

    return {
        timezone: tz,
        keys: {
            daily: `day:${dayKey}`,
            weekly: weekKey,
            monthly: monthKey,
            yearly: yearKey,
            // Legacy compat ISO keys
            legacyDaily: dayKey,
            legacyWeekly: getCurrentWeekKey(now, tz),
            legacyMonthly: getCurrentPeriodKey(now, tz),
        },
        resetsAt: {
            daily: dailyResetUtc.toISOString(),
            weekly: weeklyResetUtc.toISOString(),
            monthly: monthlyResetUtc.toISOString(),
            yearly: yearlyResetUtc.toISOString(),
        },
    };
}

export async function seedDefaultPlans() {
    for (const [idx, plan] of Object.values(PLAN_CATALOG).entries()) {
        await Plan.findOneAndUpdate(
            { id: plan.id },
            {
                $setOnInsert: {
                    id: plan.id,
                    limits: plan.limits,
                    features: plan.features,
                    isActive: true,
                    isPublic: true,
                },
                $set: {
                    name: plan.name,
                    description: plan.description,
                    tier: plan.tier,
                    version: plan.version,
                    currency: plan.currency,
                    priceMonthlyPkr: plan.priceMonthlyPkr,
                    priceQuarterlyPkr: plan.priceQuarterlyPkr,
                    priceHalfYearlyPkr: plan.priceHalfYearlyPkr,
                    priceYearlyPkr: plan.priceYearlyPkr,
                    priceMonthlyCents: plan.priceMonthlyCents,
                    priceYearlyCents: plan.priceYearlyCents,
                    isCustom: plan.isCustom,
                    isPopular: plan.isPopular,
                    sortOrder: idx,
                    allowedPlatforms: plan.allowedPlatforms,
                },
            },
            { upsert: true }
        ).catch(() => {});
    }
}

export async function getAllPlans({ includeInactive = false } = {}) {
    const filter = includeInactive ? {} : { isActive: true };
    const dbPlans = await Plan.find(filter).sort({ sortOrder: 1, priceMonthlyPkr: 1, priceMonthlyCents: 1 }).lean().catch(() => []);
    if (dbPlans.length > 0) {
        return dbPlans.map((p) => ({
            ...PLAN_CATALOG[p.id],
            ...p,
            limits: { ...(PLAN_CATALOG[p.id]?.limits || {}), ...(p.limits || {}) },
            features: { ...(PLAN_CATALOG[p.id]?.features || {}), ...(p.features || {}) },
        }));
    }
    return Object.values(PLAN_CATALOG);
}

export async function getPlanDefinition(planId) {
    const key = String(planId || "free").toLowerCase();
    const dbPlan = await Plan.findOne({ id: key }).lean().catch(() => null);
    if (dbPlan) {
        return {
            ...(PLAN_CATALOG[key] || {}),
            ...dbPlan,
            limits: { ...(PLAN_CATALOG[key]?.limits || {}), ...(dbPlan.limits || {}) },
            features: { ...(PLAN_CATALOG[key]?.features || {}), ...(dbPlan.features || {}) },
        };
    }
    return PLAN_CATALOG[key] || PLAN_CATALOG.free;
}

/**
 * Reconciles time-based subscription transitions:
 * - Expired paid/manual/trial subscription moves cleanly to `grace_period` or `expired` (never stays `active` forever!)
 */
export async function reconcileSubscriptionState(sub, now = new Date()) {
    if (!sub || sub.plan === "free" || sub.status === "free") return sub;

    const paidOrGranted = new Set(["active", "trialing", "manually_granted", "manually_extended"]);
    const end = sub.currentPeriodEnd ? new Date(sub.currentPeriodEnd) : null;
    const graceEnd = sub.gracePeriodEndsAt ? new Date(sub.gracePeriodEndsAt) : null;

    let changed = false;
    if (paidOrGranted.has(sub.status) && end && now > end) {
        if (graceEnd && now <= graceEnd) {
            sub.statusHistory = sub.statusHistory || [];
            sub.statusHistory.push({ fromStatus: sub.status, toStatus: "grace_period", reason: "Billing period ended; entered grace period", at: now });
            sub.status = "grace_period";
            changed = true;
        } else {
            sub.statusHistory = sub.statusHistory || [];
            sub.statusHistory.push({ fromStatus: sub.status, toStatus: "expired", reason: "Subscription period expired", at: now });
            sub.status = "expired";
            changed = true;
        }
    } else if ((sub.status === "grace_period" || sub.status === "past_due") && graceEnd && now > graceEnd) {
        sub.statusHistory = sub.statusHistory || [];
        sub.statusHistory.push({ fromStatus: sub.status, toStatus: "expired", reason: "Grace period expired", at: now });
        sub.status = "expired";
        changed = true;
    }

    if (changed && typeof sub.save === "function") {
        await sub.save().catch(() => {});
    }
    return sub;
}

export async function getOrCreateSubscription(workspaceOwnerId) {
    const ownerKey = String(workspaceOwnerId);
    let sub = await Subscription.findOne({ workspaceOwnerId: ownerKey });
    if (!sub) {
        const freePlan = PLAN_CATALOG.free;
        sub = await Subscription.create({
            workspaceOwnerId: ownerKey,
            plan: "free",
            status: "free",
            billingCycle: "monthly",
            currency: "PKR",
            timezone: DEFAULT_BILLING_TIMEZONE,
            billingAnchorDate: new Date(),
            limits: freePlan.limits,
            features: freePlan.features,
            allowedPlatforms: [],
            planSnapshot: buildPlanSnapshot(freePlan, "monthly"),
        });
    } else {
        await reconcileSubscriptionState(sub);
    }
    return sub;
}

/**
 * Resolves effective limits & features combining:
 * Base plan/subscription + eligible active manual grants/adjustments.
 * Handles expired/suspended subscriptions by falling back to Free limits unless inside active grace period.
 */
export async function computeEffectiveEntitlements(workspaceOwnerId, now = new Date()) {
    const ownerKey = String(workspaceOwnerId);
    const sub = await getOrCreateSubscription(ownerKey);
    const planDef = await getPlanDefinition(sub.plan);

    const activeStatuses = new Set(["free", "active", "trialing", "grace_period", "manually_granted", "manually_extended"]);
    const isEntitledToSubLimits = activeStatuses.has(sub.status) && !sub.isBlocked;

    const basePlanDef = isEntitledToSubLimits ? planDef : PLAN_CATALOG.free;
    const baseLimits = isEntitledToSubLimits
        ? { ...(basePlanDef.limits || {}), ...(sub.limits?.toObject ? sub.limits.toObject() : sub.limits || {}) }
        : { ...PLAN_CATALOG.free.limits };

    // Apply proportional multi-month ceilings for quarterly (3m) / half-yearly (6m) if not full 12m
    const cycleMonths = BILLING_DURATIONS[sub.billingCycle]?.months || 1;
    if (isEntitledToSubLimits && cycleMonths > 1 && cycleMonths < 12) {
        if (typeof baseLimits.postsPerMonth === "number") {
            baseLimits.termPosts = baseLimits.postsPerMonth * cycleMonths;
        }
        if (typeof baseLimits.aiCallsPerMonth === "number") {
            baseLimits.termAiCredits = baseLimits.aiCallsPerMonth * cycleMonths;
        }
        if (typeof baseLimits.monthlyApiCalls === "number") {
            baseLimits.termApiCalls = baseLimits.monthlyApiCalls * cycleMonths;
        }
    }

    const baseFeatures = isEntitledToSubLimits
        ? { ...(basePlanDef.features || {}), ...(sub.features || {}) }
        : { ...PLAN_CATALOG.free.features };

    // Load active non-expired manual quota adjustments
    const adjustments = await QuotaAdjustment.find({
        workspaceOwnerId: ownerKey,
        isActive: true,
        startsAt: { $lte: now },
        $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
    })
        .sort({ createdAt: 1 })
        .lean()
        .catch(() => []);

    const effectiveLimits = { ...baseLimits };
    for (const adj of adjustments) {
        const keyMap = CATEGORY_TO_LIMIT_KEYS[adj.category];
        if (!keyMap) continue;
        const limitField = keyMap[adj.period] || keyMap.monthly || keyMap.custom;
        if (!limitField) continue;

        const currentVal = effectiveLimits[limitField];
        if (adj.adjustmentType === "set_limit") {
            effectiveLimits[limitField] = Number(adj.amount);
        } else if (adj.adjustmentType === "increase" || adj.adjustmentType === "temporary_grant") {
            if (currentVal === null || currentVal === undefined) {
                effectiveLimits[limitField] = Number(adj.amount);
            } else {
                effectiveLimits[limitField] = Math.max(0, Number(currentVal) + Number(adj.amount));
            }
        } else if (adj.adjustmentType === "decrease") {
            if (typeof currentVal === "number") {
                effectiveLimits[limitField] = Math.max(0, currentVal - Number(adj.amount));
            }
        }
    }

    return {
        subscription: sub,
        planDef: basePlanDef,
        isSubscriptionActive: isEntitledToSubLimits,
        unlimitedPosts: isEntitledToSubLimits && Boolean(sub.unlimitedPosts || effectiveLimits.unlimitedPosts),
        unlimitedAi: isEntitledToSubLimits && Boolean(sub.unlimitedAi || effectiveLimits.unlimitedAi),
        baseLimits,
        effectiveLimits,
        features: baseFeatures,
        activeAdjustments: adjustments,
    };
}

/**
 * Checks whether all window caps allow `amount` BEFORE mutating, then atomically increments
 * all applicable window counters inside a workspace mutex with rollback on partial conflict.
 */
async function reserveMultiWindowCounters({ ownerKey, category, metricPrefix, amount, windowSpecs, unlimited = false, reserveOnly = false }) {
    return withWorkspaceLock(`${ownerKey}:${category}`, async () => {
        if (unlimited) {
            const updatedDocs = [];
            for (const spec of windowSpecs) {
                const doc = await UsageCounter.findOneAndUpdate(
                    { workspaceOwnerId: ownerKey, periodKey: spec.periodKey, metric: `${metricPrefix}_${spec.window}` },
                    { $inc: reserveOnly ? { reserved: amount } : { count: amount } },
                    { upsert: true, new: true }
                );
                updatedDocs.push({ spec, doc });
            }
            const monthly = updatedDocs.find((d) => d.spec.window === "monthly") || updatedDocs[0];
            return {
                allowed: true,
                unlimited: true,
                used: monthly?.doc?.count || 0,
                reserved: monthly?.doc?.reserved || 0,
                limit: null,
                remaining: null,
            };
        }

        // Pre-verify every active ceiling simultaneously (daily, weekly, monthly, yearly)
        for (const spec of windowSpecs) {
            if (typeof spec.limit !== "number" || spec.limit < 0) continue;
            await UsageCounter.updateOne(
                { workspaceOwnerId: ownerKey, periodKey: spec.periodKey, metric: `${metricPrefix}_${spec.window}` },
                { $setOnInsert: { count: 0, reserved: 0 } },
                { upsert: true }
            );
            const cur = await UsageCounter.findOne({
                workspaceOwnerId: ownerKey,
                periodKey: spec.periodKey,
                metric: `${metricPrefix}_${spec.window}`,
            }).lean();
            const currentTotal = (cur?.count || 0) + (cur?.reserved || 0);
            if (currentTotal + amount > spec.limit) {
                return {
                    allowed: false,
                    window: spec.window,
                    used: cur?.count || 0,
                    reserved: cur?.reserved || 0,
                    limit: spec.limit,
                    remaining: Math.max(0, spec.limit - currentTotal),
                };
            }
        }

        // Apply atomic conditional increments across all windows with compensating rollback
        const applied = [];
        try {
            for (const spec of windowSpecs) {
                const metricName = `${metricPrefix}_${spec.window}`;
                if (typeof spec.limit === "number" && spec.limit >= 0) {
                    const cond = {
                        workspaceOwnerId: ownerKey,
                        periodKey: spec.periodKey,
                        metric: metricName,
                        $expr: { $lte: [{ $add: [{ $ifNull: ["$count", 0] }, { $ifNull: ["$reserved", 0] }, amount] }, spec.limit] },
                    };
                    const updated = await UsageCounter.findOneAndUpdate(
                        cond,
                        { $inc: reserveOnly ? { reserved: amount } : { count: amount } },
                        { new: true }
                    );
                    if (!updated) {
                        throw Object.assign(new Error(`Quota exceeded (${spec.window})`), {
                            quotaDenied: true,
                            window: spec.window,
                            limit: spec.limit,
                        });
                    }
                    applied.push({ metricName, periodKey: spec.periodKey, doc: updated });
                } else {
                    const updated = await UsageCounter.findOneAndUpdate(
                        { workspaceOwnerId: ownerKey, periodKey: spec.periodKey, metric: metricName },
                        { $inc: reserveOnly ? { reserved: amount } : { count: amount } },
                        { upsert: true, new: true }
                    );
                    applied.push({ metricName, periodKey: spec.periodKey, doc: updated });
                }
            }
        } catch (err) {
            // Rollback any earlier window increments cleanly
            for (const step of applied) {
                await UsageCounter.updateOne(
                    { workspaceOwnerId: ownerKey, periodKey: step.periodKey, metric: step.metricName },
                    { $inc: reserveOnly ? { reserved: -amount } : { count: -amount } }
                ).catch(() => {});
            }
            if (err.quotaDenied) {
                const cur = await UsageCounter.findOne({
                    workspaceOwnerId: ownerKey,
                    periodKey: windowSpecs.find((s) => s.window === err.window)?.periodKey,
                    metric: `${metricPrefix}_${err.window}`,
                }).lean();
                const used = cur?.count || 0;
                const reserved = cur?.reserved || 0;
                return {
                    allowed: false,
                    window: err.window,
                    used,
                    reserved,
                    limit: err.limit,
                    remaining: Math.max(0, err.limit - used - reserved),
                };
            }
            throw err;
        }

        const primary = applied.find((a) => a.metricName.endsWith("_monthly")) || applied[applied.length - 1];
        const monthlySpec = windowSpecs.find((s) => s.window === "monthly") || windowSpecs[windowSpecs.length - 1];
        const usedNow = primary?.doc?.count || 0;
        const reservedNow = primary?.doc?.reserved || 0;
        return {
            allowed: true,
            used: usedNow,
            reserved: reservedNow,
            limit: monthlySpec?.limit ?? null,
            remaining: typeof monthlySpec?.limit === "number" ? Math.max(0, monthlySpec.limit - usedNow - reservedNow) : null,
            appliedWindows: applied.map((a) => ({ periodKey: a.periodKey, metric: a.metricName })),
        };
    });
}

function buildWindowSpecs(category, limits, windows) {
    const keys = CATEGORY_TO_LIMIT_KEYS[category];
    return [
        { window: "daily", periodKey: windows.keys.daily, limit: limits[keys.daily] ?? null },
        { window: "weekly", periodKey: windows.keys.weekly, limit: limits[keys.weekly] ?? null },
        { window: "monthly", periodKey: windows.keys.monthly, limit: limits[keys.monthly] ?? null },
        { window: "yearly", periodKey: windows.keys.yearly, limit: limits[keys.yearly] ?? null },
    ];
}

/**
 * PHASE 7 — ONE POST = ONE CREDIT (Reserve / Commit / Release).
 * Reserving guarantees multiple destinations in a single post job consume strictly 1 post credit.
 * Retries for the same `jobId` are idempotent and never consume additional credits.
 */
export async function reservePostCredit({ workspaceOwnerId, userId = null, jobId, destinationCount = 1, source = "composer" }) {
    const ownerKey = String(workspaceOwnerId);
    const idempotencyKey = `post_job:${String(jobId || `${Date.now()}:${Math.random()}`)}`;

    const existing = await UsageLedger.findOne({ idempotencyKey }).lean().catch(() => null);
    if (existing && (existing.status === "reserved" || existing.status === "consumed")) {
        return { allowed: true, deduplicated: true, alreadyReserved: true, ledgerId: String(existing._id) };
    }

    const ent = await computeEffectiveEntitlements(ownerKey);
    const windows = computeQuotaWindows(ent.subscription);
    const windowSpecs = buildWindowSpecs("posts", ent.effectiveLimits, windows);

    const res = await reserveMultiWindowCounters({
        ownerKey,
        category: "posts",
        metricPrefix: "posts",
        amount: 1,
        windowSpecs,
        unlimited: ent.unlimitedPosts,
        reserveOnly: true,
    });

    if (!res.allowed) {
        return res;
    }

    const ledger = await UsageLedger.findOneAndUpdate(
        { idempotencyKey },
        {
            $setOnInsert: {
                workspaceOwnerId: ownerKey,
                userId: userId ? String(userId) : null,
                subscriptionId: String(ent.subscription._id),
                category: "posts",
                operation: "publish_job",
                periodKeys: windowSpecs.map((w) => w.periodKey),
                amount: 1,
                previousBalance: res.used + res.reserved - 1,
                newBalance: res.used + res.reserved,
                relatedJobId: jobId ? String(jobId) : null,
                destinationCount: Math.max(1, Number(destinationCount) || 1),
                source,
                status: "reserved",
                idempotencyKey,
                reason: `1 post reserved for ${Math.max(1, Number(destinationCount) || 1)} destination(s)`,
            },
        },
        { upsert: true, new: true }
    );

    return {
        ...res,
        ledgerId: String(ledger._id),
        idempotencyKey,
    };
}

export async function commitPostCredit({ workspaceOwnerId, jobId, destinationCount = 1, publishedCount = 1 }) {
    const ownerKey = String(workspaceOwnerId);
    const idempotencyKey = `post_job:${String(jobId)}`;
    const ledger = await UsageLedger.findOne({ idempotencyKey });

    if (!ledger) {
        // Fallback: reserve + immediately consume (e.g. legacy worker path without prior reserve)
        const r = await reservePostCredit({ workspaceOwnerId: ownerKey, jobId, destinationCount, source: "scheduler" });
        if (!r.allowed) return r;
        return commitPostCredit({ workspaceOwnerId: ownerKey, jobId, destinationCount, publishedCount });
    }

    if (ledger.status === "consumed") {
        return { allowed: true, deduplicated: true, alreadyConsumed: true };
    }
    if (ledger.status === "released") {
        return { allowed: false, code: "RESERVATION_RELEASED", message: "Post reservation was already released." };
    }

    const keys = ledger.periodKeys || [];
    const windowNames = ["daily", "weekly", "monthly", "yearly"];
    for (let i = 0; i < Math.min(keys.length, windowNames.length); i++) {
        await UsageCounter.updateOne(
            { workspaceOwnerId: ownerKey, periodKey: keys[i], metric: `posts_${windowNames[i]}` },
            { $inc: { reserved: -ledger.amount, count: ledger.amount } }
        ).catch(() => {});
    }

    ledger.status = "consumed";
    ledger.destinationCount = Math.max(1, Number(destinationCount) || 1);
    ledger.reason = `1 post used — published to ${publishedCount} of ${ledger.destinationCount} destination(s)`;
    await ledger.save();

    return { allowed: true, committed: true };
}

export async function releasePostCredit({ workspaceOwnerId, jobId, reason = "Cancelled or permanently failed with 0 published destinations" }) {
    const ownerKey = String(workspaceOwnerId);
    const idempotencyKey = `post_job:${String(jobId)}`;
    const ledger = await UsageLedger.findOne({ idempotencyKey });
    if (!ledger) return { released: false, notFound: true };
    if (ledger.status !== "reserved") {
        return { released: false, status: ledger.status };
    }

    const keys = ledger.periodKeys || [];
    const windowNames = ["daily", "weekly", "monthly", "yearly"];
    for (let i = 0; i < Math.min(keys.length, windowNames.length); i++) {
        await UsageCounter.updateOne(
            { workspaceOwnerId: ownerKey, periodKey: keys[i], metric: `posts_${windowNames[i]}`, reserved: { $gte: ledger.amount } },
            { $inc: { reserved: -ledger.amount } }
        ).catch(() => {});
    }

    ledger.status = "released";
    ledger.reason = reason;
    await ledger.save();

    return { released: true };
}

/**
 * Atomic AI credit reservation / consumption / failure release.
 */
export async function reserveAiCredits({ workspaceOwnerId, userId = null, operation = "basic_caption", platformCount = 1, idempotencyKey = null }) {
    const cost = getAiCreditCost(operation, { platformCount });
    if (cost <= 0) return { allowed: true, cost: 0, noCharge: true };

    const ownerKey = String(workspaceOwnerId);
    if (idempotencyKey) {
        const existing = await UsageLedger.findOne({ idempotencyKey }).lean().catch(() => null);
        if (existing) {
            return { allowed: true, deduplicated: true, cost, ledgerId: String(existing._id), idempotencyKey };
        }
    }

    const ent = await computeEffectiveEntitlements(ownerKey);
    const windows = computeQuotaWindows(ent.subscription);
    const windowSpecs = buildWindowSpecs("ai_credits", ent.effectiveLimits, windows);

    const res = await reserveMultiWindowCounters({
        ownerKey,
        category: "ai_credits",
        metricPrefix: "ai_credits",
        amount: cost,
        windowSpecs,
        unlimited: ent.unlimitedAi,
        reserveOnly: true,
    });
    if (!res.allowed) return { ...res, cost };

    const key = idempotencyKey || `ai:${ownerKey}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
    const ledger = await UsageLedger.create({
        workspaceOwnerId: ownerKey,
        userId: userId ? String(userId) : null,
        subscriptionId: String(ent.subscription._id),
        category: "ai_credits",
        operation,
        periodKeys: windowSpecs.map((w) => w.periodKey),
        amount: cost,
        previousBalance: res.used + res.reserved - cost,
        newBalance: res.used + res.reserved,
        source: "ai_studio",
        status: "reserved",
        idempotencyKey: key,
        reason: `${cost} AI credit(s) reserved for ${operation}`,
    });

    return { ...res, cost, ledgerId: String(ledger._id), idempotencyKey: key };
}

export async function commitAiCredits(ledgerId) {
    if (!ledgerId) return;
    const ledger = await UsageLedger.findById(ledgerId);
    if (!ledger || ledger.status !== "reserved") return;

    const windowNames = ["daily", "weekly", "monthly", "yearly"];
    for (let i = 0; i < Math.min(ledger.periodKeys.length, windowNames.length); i++) {
        await UsageCounter.updateOne(
            { workspaceOwnerId: ledger.workspaceOwnerId, periodKey: ledger.periodKeys[i], metric: `ai_credits_${windowNames[i]}` },
            { $inc: { reserved: -ledger.amount, count: ledger.amount } }
        ).catch(() => {});
    }
    ledger.status = "consumed";
    ledger.reason = `${ledger.amount} AI credit(s) consumed for ${ledger.operation}`;
    await ledger.save();
}

export async function releaseAiCredits(ledgerId, reason = "AI operation failed without usable content") {
    if (!ledgerId) return;
    const ledger = await UsageLedger.findById(ledgerId);
    if (!ledger || ledger.status !== "reserved") return;

    const windowNames = ["daily", "weekly", "monthly", "yearly"];
    for (let i = 0; i < Math.min(ledger.periodKeys.length, windowNames.length); i++) {
        await UsageCounter.updateOne(
            { workspaceOwnerId: ledger.workspaceOwnerId, periodKey: ledger.periodKeys[i], metric: `ai_credits_${windowNames[i]}`, reserved: { $gte: ledger.amount } },
            { $inc: { reserved: -ledger.amount } }
        ).catch(() => {});
    }
    ledger.status = "released";
    ledger.reason = reason;
    await ledger.save();
}

/**
 * Customer-facing public API quota enforcement (strictly separate from AI credits & publishing).
 */
export async function consumeApiQuota({ workspaceOwnerId, userId = null, keyId = null, endpoint = "/api/developer/public/posts" }) {
    const ownerKey = String(workspaceOwnerId);
    const ent = await computeEffectiveEntitlements(ownerKey);
    const windows = computeQuotaWindows(ent.subscription);
    const windowSpecs = buildWindowSpecs("api_calls", ent.effectiveLimits, windows);

    const res = await reserveMultiWindowCounters({
        ownerKey,
        category: "api_calls",
        metricPrefix: "api_calls",
        amount: 1,
        windowSpecs,
        unlimited: false,
        reserveOnly: false,
    });
    if (!res.allowed) return res;

    await UsageLedger.create({
        workspaceOwnerId: ownerKey,
        userId: userId ? String(userId) : null,
        subscriptionId: String(ent.subscription._id),
        category: "api_calls",
        operation: endpoint,
        periodKeys: windowSpecs.map((w) => w.periodKey),
        amount: 1,
        previousBalance: Math.max(0, res.used - 1),
        newBalance: res.used,
        relatedJobId: keyId ? String(keyId) : null,
        source: "api",
        status: "consumed",
        reason: `Customer API call to ${endpoint}`,
    }).catch(() => {});

    return res;
}

/**
 * Backward-compatible `consumeQuota` wrapper for existing callers (publishing, AI, public API).
 */
export async function consumeQuota(workspaceOwnerId, metric, amount = 1, options = {}) {
    const ownerKey = String(workspaceOwnerId);
    if (metric === "posts_published") {
        const jobId = options.jobId || `direct:${ownerKey}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
        const r = await reservePostCredit({
            workspaceOwnerId: ownerKey,
            userId: options.userId || null,
            jobId,
            destinationCount: options.destinationCount || 1,
            source: options.source || "scheduler",
        });
        if (!r.allowed) return r;
        await commitPostCredit({ workspaceOwnerId: ownerKey, jobId, destinationCount: options.destinationCount || 1, publishedCount: options.destinationCount || 1 });
        return r;
    }

    if (metric === "ai_calls") {
        const r = await reserveAiCredits({
            workspaceOwnerId: ownerKey,
            userId: options.userId || null,
            operation: options.operation || "basic_caption",
            platformCount: options.platformCount || 1,
        });
        if (!r.allowed) return r;
        if (r.ledgerId) await commitAiCredits(r.ledgerId);
        return r;
    }

    if (metric === "api_calls") {
        return consumeApiQuota({ workspaceOwnerId: ownerKey, userId: options.userId, endpoint: options.endpoint || "/api/public" });
    }

    const ent = await computeEffectiveEntitlements(ownerKey);
    const windows = computeQuotaWindows(ent.subscription);
    const limit = ent.effectiveLimits.storageMb ? ent.effectiveLimits.storageMb * 1024 * 1024 : null;
    return reserveMultiWindowCounters({
        ownerKey,
        category: "media_bytes",
        metricPrefix: "media_bytes",
        amount,
        windowSpecs: [{ window: "monthly", periodKey: windows.keys.monthly, limit }],
        unlimited: false,
        reserveOnly: false,
    });
}

/**
 * Enforces connected social account entitlement on OAuth connect/callback.
 * Reconnecting an already-linked (userId, platform, platformUserId) does NOT consume a new slot.
 */
export async function checkConnectedAccountLimit(workspaceOwnerId, { userId = null, platform = null, platformUserId = null } = {}) {
    const ownerKey = String(workspaceOwnerId);
    const ent = await computeEffectiveEntitlements(ownerKey);
    const limit = ent.effectiveLimits.socialAccounts;

    if (platform && platformUserId && userId) {
        const existing = await SocialAccount.findOne({
            userId: String(userId),
            platform: String(platform).toLowerCase(),
            platformUserId: String(platformUserId),
            isConnected: true,
        }).lean().catch(() => null);
        if (existing) {
            return { allowed: true, reconnect: true, limit };
        }
    }

    const currentCount = await SocialAccount.countDocuments({
        $or: [{ workspaceOwnerId: ownerKey }, { userId: ownerKey }],
        isConnected: true,
    });

    if (typeof limit === "number" && currentCount >= limit) {
        return {
            allowed: false,
            code: "SOCIAL_ACCOUNT_LIMIT_REACHED",
            used: currentCount,
            limit,
            message: `Your ${ent.planDef.name} plan allows up to ${limit} connected account(s). You currently have ${currentCount}. Upgrade your plan or request a quota increase.`,
        };
    }

    return { allowed: true, used: currentCount, limit };
}

/**
 * Enforces team seat entitlement (workspace owner counts as 1 seat + active/invited members).
 */
export async function checkTeamSeatLimit(workspaceOwnerId, { email = null } = {}) {
    const ownerKey = String(workspaceOwnerId);
    const ent = await computeEffectiveEntitlements(ownerKey);
    const limit = ent.effectiveLimits.teamMembers;

    if (email) {
        const alreadyMember = await TeamMember.findOne({ ownerId: ownerKey, email: String(email).trim().toLowerCase() }).lean().catch(() => null);
        if (alreadyMember) {
            return { allowed: true, existingMember: true, limit };
        }
    }

    const extraMembers = await TeamMember.countDocuments({ ownerId: ownerKey });
    const seatsUsed = 1 + extraMembers; // Workspace owner = 1 seat

    if (typeof limit === "number" && seatsUsed >= limit) {
        return {
            allowed: false,
            code: "TEAM_SEAT_LIMIT_REACHED",
            used: seatsUsed,
            limit,
            message: `Your ${ent.planDef.name} plan includes ${limit} team seat(s) including the workspace owner (${seatsUsed}/${limit} used). Upgrade your plan to invite more team members.`,
        };
    }

    return { allowed: true, used: seatsUsed, limit };
}

export async function isPlatformAllowedForWorkspace(workspaceOwnerId, platform) {
    const plat = String(platform || "").toLowerCase();
    const sub = await getOrCreateSubscription(workspaceOwnerId);
    if (Array.isArray(sub.disabledPlatforms) && sub.disabledPlatforms.includes(plat)) {
        return { allowed: false, reason: `Platform "${plat}" is disabled for this workspace by administrator.` };
    }
    const rawAllowed = Array.isArray(sub.allowedPlatforms) ? sub.allowedPlatforms : [];
    const isLegacyFiveDefault =
        rawAllowed.length === SUPPORTED_CORE_PLATFORM_IDS.length &&
        SUPPORTED_CORE_PLATFORM_IDS.every((p) => rawAllowed.includes(p));
    if (rawAllowed.length > 0 && !isLegacyFiveDefault && !rawAllowed.includes(plat)) {
        return { allowed: false, reason: `Platform "${plat}" is not included in this workspace's allowed platforms.` };
    }
    return { allowed: true };
}

export async function applyManualQuotaAdjustment({
    workspaceOwnerId,
    targetUserId = null,
    targetEmail = null,
    category,
    period = "monthly",
    adjustmentType,
    amount,
    startsAt = new Date(),
    expiresAt = null,
    reason,
    actingAdminId,
    actingAdminEmail = null,
}) {
    if (!reason || !String(reason).trim()) {
        throw new Error("Administrative reason is required for every quota adjustment.");
    }
    if (!CATEGORY_TO_LIMIT_KEYS[category]) {
        throw new Error(`Unsupported quota category "${category}".`);
    }

    const ownerKey = String(workspaceOwnerId);
    const before = await computeEffectiveEntitlements(ownerKey);
    const keyMap = CATEGORY_TO_LIMIT_KEYS[category];
    const limitField = keyMap[period] || keyMap.monthly || keyMap.custom;
    const prevValue = before.effectiveLimits[limitField] ?? null;

    if (adjustmentType === "revoke_grant") {
        await QuotaAdjustment.updateMany(
            {
                workspaceOwnerId: ownerKey,
                category,
                period,
                isActive: true,
                adjustmentType: { $in: ["temporary_grant", "increase", "set_limit"] },
            },
            {
                $set: {
                    isActive: false,
                    revokedAt: new Date(),
                    revokedBy: String(actingAdminId),
                    revokeReason: String(reason).trim(),
                },
            }
        );
    }

    const adj = await QuotaAdjustment.create({
        workspaceOwnerId: ownerKey,
        targetUserId: targetUserId ? String(targetUserId) : null,
        targetEmail,
        category,
        period,
        adjustmentType,
        amount: Number(amount) || 0,
        previousEntitlement: typeof prevValue === "number" ? prevValue : null,
        startsAt: startsAt ? new Date(startsAt) : new Date(),
        expiresAt: expiresAt ? new Date(expiresAt) : null,
        isActive: adjustmentType !== "revoke_grant",
        reason: String(reason).trim(),
        actingAdminId: String(actingAdminId),
        actingAdminEmail,
    });

    const after = await computeEffectiveEntitlements(ownerKey);
    const nextValue = after.effectiveLimits[limitField] ?? null;
    adj.newEntitlement = typeof nextValue === "number" ? nextValue : null;
    await adj.save();

    await UsageLedger.create({
        workspaceOwnerId: ownerKey,
        userId: String(actingAdminId),
        subscriptionId: String(before.subscription._id),
        category: category === "storage_mb" ? "media_bytes" : category === "automations" ? "posts" : category,
        operation: `manual_${adjustmentType}`,
        amount: Number(amount) || 0,
        previousBalance: typeof prevValue === "number" ? prevValue : 0,
        newBalance: typeof nextValue === "number" ? nextValue : 0,
        source: "admin_adjustment",
        status: "consumed",
        reason: String(reason).trim(),
    }).catch(() => {});

    return { adjustment: adj, entitlements: after };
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
    const sub = await getOrCreateSubscription(ownerKey);
    const windows = computeQuotaWindows(sub);
    const activeKeys = [
        windows.keys.daily,
        windows.keys.weekly,
        windows.keys.monthly,
        windows.keys.yearly,
        windows.keys.legacyDaily,
        windows.keys.legacyWeekly,
        windows.keys.legacyMonthly,
    ];
    await UsageCounter.deleteMany({
        workspaceOwnerId: ownerKey,
        periodKey: { $in: activeKeys },
    });
    return { reset: true, periodKey: windows.keys.monthly };
}

/**
 * Full authoritative Customer Usage & Quota Summary backed by real DB collections.
 */
export async function getUsageSummary(workspaceOwnerId) {
    const ownerKey = String(workspaceOwnerId);
    const ent = await computeEffectiveEntitlements(ownerKey);
    const sub = ent.subscription;
    const windows = computeQuotaWindows(sub);

    const periodKeys = [
        windows.keys.daily,
        windows.keys.weekly,
        windows.keys.monthly,
        windows.keys.yearly,
        windows.keys.legacyMonthly,
    ];

    const [counters, connectedCount, extraMembers, ledgerEntries, adjustmentHistory] = await Promise.all([
        UsageCounter.find({ workspaceOwnerId: ownerKey, periodKey: { $in: periodKeys } }).lean(),
        SocialAccount.countDocuments({ $or: [{ workspaceOwnerId: ownerKey }, { userId: ownerKey }], isConnected: true }),
        TeamMember.countDocuments({ ownerId: ownerKey }),
        UsageLedger.find({ workspaceOwnerId: ownerKey }).sort({ createdAt: -1 }).limit(30).lean(),
        QuotaAdjustment.find({ workspaceOwnerId: ownerKey }).sort({ createdAt: -1 }).limit(20).lean(),
    ]);

    const findMetric = (metric, periodKey) => counters.find((c) => c.metric === metric && c.periodKey === periodKey) || { count: 0, reserved: 0 };

    const postsDaily = findMetric("posts_daily", windows.keys.daily);
    const postsWeekly = findMetric("posts_weekly", windows.keys.weekly);
    const postsMonthly = findMetric("posts_monthly", windows.keys.monthly);
    const postsYearly = findMetric("posts_yearly", windows.keys.yearly);

    const aiDaily = findMetric("ai_credits_daily", windows.keys.daily);
    const aiWeekly = findMetric("ai_credits_weekly", windows.keys.weekly);
    const aiMonthly = findMetric("ai_credits_monthly", windows.keys.monthly);
    const aiYearly = findMetric("ai_credits_yearly", windows.keys.yearly);

    const apiDaily = findMetric("api_calls_daily", windows.keys.daily);
    const apiWeekly = findMetric("api_calls_weekly", windows.keys.weekly);
    const apiMonthly = findMetric("api_calls_monthly", windows.keys.monthly);
    const apiYearly = findMetric("api_calls_yearly", windows.keys.yearly);

    const releasedCount = ledgerEntries.filter((l) => l.status === "released").length;
    const periodEnd = sub.currentPeriodEnd ? new Date(sub.currentPeriodEnd) : null;
    const remainingDays = periodEnd ? Math.max(0, Math.ceil((periodEnd.getTime() - Date.now()) / 86400000)) : null;

    const buildBucket = (row, limit, unlimited = false) => {
        const consumed = row.count || 0;
        const reserved = row.reserved || 0;
        const effLimit = unlimited ? null : (typeof limit === "number" ? limit : null);
        const remaining = effLimit === null ? null : Math.max(0, effLimit - consumed - reserved);
        return { consumed, reserved, used: consumed + reserved, limit: effLimit, remaining, unlimited };
    };

    return {
        periodKey: windows.keys.monthly,
        timezone: windows.timezone,
        plan: sub.plan,
        planName: ent.planDef.name,
        status: sub.status,
        billingCycle: sub.billingCycle,
        subscriptionStart: sub.currentPeriodStart,
        subscriptionExpiry: sub.currentPeriodEnd,
        renewalDate: sub.currentPeriodEnd,
        remainingDays,
        resetsAt: windows.resetsAt,
        unlimitedPosts: ent.unlimitedPosts,
        unlimitedAi: ent.unlimitedAi,
        isComplimentary: Boolean(sub.isComplimentary),
        allowedPlatforms: sub.allowedPlatforms || [],
        disabledPlatforms: sub.disabledPlatforms || [],
        features: ent.features,
        limits: ent.effectiveLimits,
        baseLimits: ent.baseLimits,
        releasedEntriesCount: releasedCount,
        buckets: {
            posts: {
                daily: buildBucket(postsDaily, ent.effectiveLimits.dailyPosts, ent.unlimitedPosts),
                weekly: buildBucket(postsWeekly, ent.effectiveLimits.weeklyPosts, ent.unlimitedPosts),
                monthly: buildBucket(postsMonthly, ent.effectiveLimits.postsPerMonth, ent.unlimitedPosts),
                yearly: buildBucket(postsYearly, ent.effectiveLimits.yearlyPosts, ent.unlimitedPosts),
            },
            aiCredits: {
                daily: buildBucket(aiDaily, ent.effectiveLimits.dailyAiCredits, ent.unlimitedAi),
                weekly: buildBucket(aiWeekly, ent.effectiveLimits.weeklyAiCredits, ent.unlimitedAi),
                monthly: buildBucket(aiMonthly, ent.effectiveLimits.aiCallsPerMonth, ent.unlimitedAi),
                yearly: buildBucket(aiYearly, ent.effectiveLimits.yearlyAiCredits, ent.unlimitedAi),
            },
            apiCalls: {
                daily: buildBucket(apiDaily, ent.effectiveLimits.dailyApiCalls),
                weekly: buildBucket(apiWeekly, ent.effectiveLimits.weeklyApiCalls),
                monthly: buildBucket(apiMonthly, ent.effectiveLimits.monthlyApiCalls),
                yearly: buildBucket(apiYearly, ent.effectiveLimits.yearlyApiCalls),
            },
            socialAccounts: {
                used: connectedCount,
                limit: ent.effectiveLimits.socialAccounts,
                remaining: typeof ent.effectiveLimits.socialAccounts === "number" ? Math.max(0, ent.effectiveLimits.socialAccounts - connectedCount) : null,
            },
            teamSeats: {
                used: 1 + extraMembers,
                limit: ent.effectiveLimits.teamMembers,
                remaining: typeof ent.effectiveLimits.teamMembers === "number" ? Math.max(0, ent.effectiveLimits.teamMembers - (1 + extraMembers)) : null,
            },
        },
        recentLedger: ledgerEntries,
        adjustments: adjustmentHistory,
        // Backward-compatible flat fields expected by QuotaTracker & older tests/UI
        usage: {
            aiCalls: aiMonthly.count || 0,
            postsPublished: postsMonthly.count || 0,
            postsPublishedDaily: postsDaily.count || 0,
            postsPublishedWeekly: postsWeekly.count || 0,
            apiCalls: apiMonthly.count || 0,
            connectedAccounts: connectedCount,
            teamSeatsUsed: 1 + extraMembers,
            mediaBytes: 0,
        },
    };
}
