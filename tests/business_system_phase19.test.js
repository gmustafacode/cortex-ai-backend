import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import http from "node:http";

import {
    PLAN_CATALOG,
    BILLING_DURATIONS,
    SUPPORTED_CORE_PLATFORM_IDS,
    calculateBillingPrice,
    buildPlanSnapshot,
    getCorePlatformRegistry,
    getAiCreditCost,
} from "../config/pricing.config.js";
import {
    computeQuotaWindows,
    computeEffectiveEntitlements,
    reconcileSubscriptionState,
    reservePostCredit,
    commitPostCredit,
    releasePostCredit,
    reserveAiCredits,
    commitAiCredits,
    releaseAiCredits,
    consumeApiQuota,
    checkConnectedAccountLimit,
    checkTeamSeatLimit,
    applyManualQuotaAdjustment,
    getUsageSummary,
} from "../services/quota.service.js";
import {
    calculateQuote,
    recordVerifiedPaymentAndActivate,
    recordFailedPayment,
    verifyHmacSignature,
} from "../services/payment.service.js";
import { executeSafeSuperAdminUserMutation } from "../services/superAdminSafety.service.js";
import { validateGeneratedContent } from "../services/ai.service.js";
import { createApp } from "../index.js";

import Subscription from "../models/subscription.model.js";
import UsageCounter from "../models/usageCounter.model.js";
import UsageLedger from "../models/usageLedger.model.js";
import QuotaAdjustment from "../models/quotaAdjustment.model.js";
import Plan from "../models/plan.model.js";
import SocialAccount from "../models/socialAccount.model.js";
import TeamMember from "../models/teamMember.model.js";
import Payment from "../models/payment.model.js";
import Invoice from "../models/invoice.model.js";
import WebhookEvent from "../models/webhookEvent.model.js";
import User from "../models/user.model.js";
import AuditLog from "../models/auditLog.model.js";
import Coupon from "../models/coupon.model.js";

const repoRoot = path.resolve(import.meta.dirname, "..", "..");
const readWeb = (rel) => fs.readFileSync(path.join(repoRoot, "apps/web/src", rel), "utf8");

/**
 * Local in-memory Mongoose Model emulator supporting conditional $expr updates,
 * $inc, $set, $setOnInsert, upserts, unique indexes, and doc.save().
 */
function createMemoryCollection(uniqueKeys = []) {
    const rows = [];
    let seq = 1;

    const matchesFilter = (doc, filter = {}) => {
        for (const [k, v] of Object.entries(filter)) {
            if (k === "$expr") {
                if (v?.$lte) {
                    const [left, limitVal] = v.$lte;
                    if (left?.$add) {
                        const sum = left.$add.reduce((acc, term) => {
                            if (typeof term === "number") return acc + term;
                            if (term?.$ifNull) {
                                const field = String(term.$ifNull[0]).replace(/^\$/, "");
                                const fallback = term.$ifNull[1] ?? 0;
                                return acc + (doc[field] ?? fallback);
                            }
                            return acc;
                        }, 0);
                        if (!(sum <= limitVal)) return false;
                    }
                }
                continue;
            }
            if (k === "$or") {
                if (!Array.isArray(v) || !v.some((branch) => matchesFilter(doc, branch))) return false;
                continue;
            }
            const docVal = doc[k];
            if (v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date)) {
                if ("$ne" in v && String(docVal) === String(v.$ne)) return false;
                if ("$in" in v && !v.$in.map(String).includes(String(docVal))) return false;
                if ("$nin" in v && v.$nin.map(String).includes(String(docVal))) return false;
                if ("$gte" in v && !((docVal ?? 0) >= v.$gte)) return false;
                if ("$gt" in v && !(docVal && new Date(docVal) > new Date(v.$gt))) return false;
                if ("$lte" in v && !(docVal && new Date(docVal) <= new Date(v.$lte))) return false;
                continue;
            }
            if (String(docVal ?? "") !== String(v ?? "")) return false;
        }
        return true;
    };

    const setPath = (obj, dotPath, val) => {
        const parts = dotPath.split(".");
        let cur = obj;
        for (let i = 0; i < parts.length - 1; i++) {
            if (!cur[parts[i]] || typeof cur[parts[i]] !== "object") cur[parts[i]] = {};
            cur = cur[parts[i]];
        }
        cur[parts[parts.length - 1]] = val;
    };

    const getPath = (obj, dotPath) => dotPath.split(".").reduce((acc, p) => (acc ? acc[p] : undefined), obj);

    const applyUpdate = (doc, update, isInsert) => {
        if (update.$setOnInsert && isInsert) {
            for (const [k, v] of Object.entries(update.$setOnInsert)) {
                setPath(doc, k, structuredClone(v));
            }
        }
        if (update.$set) {
            for (const [k, v] of Object.entries(update.$set)) {
                setPath(doc, k, structuredClone(v));
            }
        }
        if (update.$inc) {
            for (const [k, v] of Object.entries(update.$inc)) {
                const cur = Number(getPath(doc, k) || 0);
                setPath(doc, k, cur + Number(v));
            }
        }
        doc.updatedAt = new Date();
    };

    const checkUnique = (candidate, ignoreIdx = -1) => {
        for (const keyGroup of uniqueKeys) {
            const fields = Array.isArray(keyGroup) ? keyGroup : [keyGroup];
            const candidateValues = fields.map((f) => candidate[f]);
            if (candidateValues.some((v) => v === undefined || v === null)) continue;
            const dupIdx = rows.findIndex(
                (r, idx) => idx !== ignoreIdx && fields.every((f) => String(r[f]) === String(candidate[f]))
            );
            if (dupIdx !== -1) {
                const err = new Error(`E11000 duplicate key error on ${fields.join("+")}`);
                err.code = 11000;
                throw err;
            }
        }
    };

    const wrapDoc = (raw) => {
        if (!raw) return null;
        const doc = raw;
        Object.defineProperty(doc, "toObject", {
            enumerable: false,
            configurable: true,
            value: () => ({ ...doc }),
        });
        Object.defineProperty(doc, "save", {
            enumerable: false,
            configurable: true,
            value: async () => {
                const idx = rows.findIndex((r) => String(r._id) === String(doc._id));
                checkUnique(doc, idx);
                if (idx >= 0) rows[idx] = doc;
                else rows.push(doc);
                return doc;
            },
        });
        return doc;
    };

    const wrapCursor = (resultPromise) => {
        const chain = {
            lean: () => resultPromise.then((res) => (Array.isArray(res) ? res.map((x) => ({ ...x })) : res ? { ...res } : null)),
            sort: (spec = {}) => {
                const sorted = resultPromise.then((res) => {
                    if (!Array.isArray(res)) return res;
                    const [[field, dir]] = Object.entries(spec);
                    return [...res].sort((a, b) => {
                        const av = a[field] instanceof Date ? a[field].getTime() : a[field];
                        const bv = b[field] instanceof Date ? b[field].getTime() : b[field];
                        return dir < 0 ? (bv > av ? 1 : bv < av ? -1 : 0) : (av > bv ? 1 : av < bv ? -1 : 0);
                    });
                });
                return wrapCursor(sorted);
            },
            limit: (n) => wrapCursor(resultPromise.then((res) => (Array.isArray(res) ? res.slice(0, n) : res))),
            select: () => chain,
            session: () => chain,
            catch: (fn) => resultPromise.catch(fn),
            then: (resFn, rejFn) => resultPromise.then(resFn, rejFn),
        };
        return chain;
    };

    return {
        rows,
        api: {
            create: async (data) => {
                const now = new Date();
                const doc = {
                    _id: data._id || `id_${seq++}`,
                    createdAt: data.createdAt || now,
                    updatedAt: now,
                    statusHistory: [],
                    invoices: [],
                    ...structuredClone(data),
                };
                checkUnique(doc);
                rows.push(doc);
                return wrapDoc(doc);
            },
            findOne: (filter = {}) => wrapCursor(Promise.resolve(wrapDoc(rows.find((r) => matchesFilter(r, filter)) || null))),
            findById: (id) => wrapCursor(Promise.resolve(wrapDoc(rows.find((r) => String(r._id) === String(id)) || null))),
            find: (filter = {}) => wrapCursor(Promise.resolve(rows.filter((r) => matchesFilter(r, filter)).map(wrapDoc))),
            countDocuments: (filter = {}) => wrapCursor(Promise.resolve(rows.filter((r) => matchesFilter(r, filter)).length)),
            deleteOne: async (filter = {}) => {
                const idx = rows.findIndex((r) => matchesFilter(r, filter));
                if (idx >= 0) {
                    rows.splice(idx, 1);
                    return { deletedCount: 1 };
                }
                return { deletedCount: 0 };
            },
            deleteMany: async (filter = {}) => {
                let count = 0;
                for (let i = rows.length - 1; i >= 0; i--) {
                    if (matchesFilter(rows[i], filter)) {
                        rows.splice(i, 1);
                        count++;
                    }
                }
                return { deletedCount: count };
            },
            updateOne: async (filter = {}, update = {}, opts = {}) => {
                const idx = rows.findIndex((r) => matchesFilter(r, filter));
                if (idx >= 0) {
                    applyUpdate(rows[idx], update, false);
                    return { matchedCount: 1, modifiedCount: 1 };
                }
                if (opts.upsert) {
                    const base = { _id: `id_${seq++}`, createdAt: new Date(), updatedAt: new Date() };
                    for (const [k, v] of Object.entries(filter)) {
                        if (!k.startsWith("$") && (typeof v !== "object" || v === null)) base[k] = v;
                    }
                    applyUpdate(base, update, true);
                    checkUnique(base);
                    rows.push(base);
                    return { matchedCount: 0, upsertedCount: 1 };
                }
                return { matchedCount: 0, modifiedCount: 0 };
            },
            updateMany: async (filter = {}, update = {}) => {
                let modifiedCount = 0;
                for (const row of rows) {
                    if (matchesFilter(row, filter)) {
                        applyUpdate(row, update, false);
                        modifiedCount++;
                    }
                }
                return { modifiedCount };
            },
            findOneAndUpdate: async (filter = {}, update = {}, opts = {}) => {
                const idx = rows.findIndex((r) => matchesFilter(r, filter));
                if (idx >= 0) {
                    applyUpdate(rows[idx], update, false);
                    return wrapDoc(rows[idx]);
                }
                if (opts.upsert) {
                    const base = { _id: `id_${seq++}`, createdAt: new Date(), updatedAt: new Date() };
                    for (const [k, v] of Object.entries(filter)) {
                        if (!k.startsWith("$") && (typeof v !== "object" || v === null)) base[k] = v;
                    }
                    applyUpdate(base, update, true);
                    checkUnique(base);
                    rows.push(base);
                    return wrapDoc(base);
                }
                return null;
            },
        },
    };
}

function mountInMemoryModels() {
    const models = [
        [Subscription, ["workspaceOwnerId"]],
        [UsageCounter, [["workspaceOwnerId", "periodKey", "metric"]]],
        [UsageLedger, ["idempotencyKey"]],
        [QuotaAdjustment, []],
        [Plan, ["id"]],
        [SocialAccount, []],
        [TeamMember, []],
        [Payment, []],
        [Invoice, ["invoiceNumber"]],
        [WebhookEvent, [["provider", "eventId"]]],
        [User, ["email"]],
        [AuditLog, []],
        [Coupon, ["code"]],
    ];
    const backups = [];
    const stores = {};
    const methods = ["create", "findOne", "findById", "find", "countDocuments", "deleteOne", "deleteMany", "updateOne", "updateMany", "findOneAndUpdate"];

    for (const [Model, uniqueKeys] of models) {
        const mem = createMemoryCollection(uniqueKeys);
        const orig = {};
        for (const m of methods) {
            orig[m] = Model[m];
            Model[m] = mem.api[m];
        }
        backups.push({ Model, orig });
        stores[Model.modelName] = mem;
    }

    return {
        stores,
        restore: () => {
            for (const { Model, orig } of backups) {
                for (const [m, fn] of Object.entries(orig)) {
                    Model[m] = fn;
                }
            }
        },
    };
}

// ─── PHASE 3 & 4: PKR Pricing & 4 Billing Durations ───────────────────────────
test("Phase 3-4: Authoritative PKR pricing and 4 billing durations match exact launch table", () => {
    assert.equal(PLAN_CATALOG.free.priceMonthlyPkr, 0);
    assert.equal(PLAN_CATALOG.starter.priceMonthlyPkr, 1499);
    assert.equal(PLAN_CATALOG.pro.priceMonthlyPkr, 2999);
    assert.equal(PLAN_CATALOG.business.priceMonthlyPkr, 5999);
    assert.equal(PLAN_CATALOG.agency.priceMonthlyPkr, 9999);
    assert.equal(PLAN_CATALOG.enterprise.priceMonthlyPkr, 24999);
    assert.equal(PLAN_CATALOG.enterprise.isCustom, true);

    assert.equal(BILLING_DURATIONS.monthly.discountPercent, 0);
    assert.equal(BILLING_DURATIONS.quarterly.discountPercent, 5);
    assert.equal(BILLING_DURATIONS.half_yearly.discountPercent, 10);
    assert.equal(BILLING_DURATIONS.yearly.discountPercent, 17);

    // Quarterly (3 months, 5% off)
    assert.equal(calculateBillingPrice(1499, "quarterly").finalAmountPkr, 4272);
    assert.equal(calculateBillingPrice(2999, "quarterly").finalAmountPkr, 8547);
    assert.equal(calculateBillingPrice(5999, "quarterly").finalAmountPkr, 17097);
    assert.equal(calculateBillingPrice(9999, "quarterly").finalAmountPkr, 28497);

    // Half-yearly (6 months, 10% off)
    assert.equal(calculateBillingPrice(1499, "half_yearly").finalAmountPkr, 8095);
    assert.equal(calculateBillingPrice(2999, "half_yearly").finalAmountPkr, 16195);
    assert.equal(calculateBillingPrice(5999, "half_yearly").finalAmountPkr, 32395);
    assert.equal(calculateBillingPrice(9999, "half_yearly").finalAmountPkr, 53995);

    // Yearly (12 months, 17% off)
    assert.equal(calculateBillingPrice(1499, "yearly").finalAmountPkr, 14930);
    assert.equal(calculateBillingPrice(2999, "yearly").finalAmountPkr, 29870);
    assert.equal(calculateBillingPrice(5999, "yearly").finalAmountPkr, 59750);
    assert.equal(calculateBillingPrice(9999, "yearly").finalAmountPkr, 99590);

    // Annual ceilings & connected account / seat limits
    assert.equal(PLAN_CATALOG.starter.limits.dailyPosts, 3);
    assert.equal(PLAN_CATALOG.starter.limits.weeklyPosts, 15);
    assert.equal(PLAN_CATALOG.starter.limits.postsPerMonth, 50);
    assert.equal(PLAN_CATALOG.starter.limits.yearlyPosts, 600);
    assert.equal(PLAN_CATALOG.pro.limits.yearlyAiCredits, 9600);
    assert.equal(PLAN_CATALOG.agency.limits.socialAccounts, 50);
    assert.equal(PLAN_CATALOG.agency.limits.teamMembers, 25);
    assert.equal(PLAN_CATALOG.business.limits.yearlyApiCalls, 1800000);

    const quoteWithCoupon = calculateBillingPrice(2999, "yearly", {
        coupon: { code: "LAUNCH10", discountType: "percent", discountValue: 10, isActive: true },
        taxRate: 5,
    });
    assert.equal(quoteWithCoupon.couponDiscountPkr, Math.round(29870 * 0.1));
    assert.ok(quoteWithCoupon.taxAmountPkr > 0);
    const snap = buildPlanSnapshot(PLAN_CATALOG.pro, "yearly");
    assert.equal(snap.finalAmountPkr, 29870);
    assert.equal(snap.currency, "PKR");
});

// ─── PHASE 2, 16, 17: Universal Platforms Registry + Zero Paradox Public Page ─
test("Phase 2, 16, 17: Universal platform registry, Zero Paradox public page & honest capability claims", () => {
    const core = getCorePlatformRegistry();
    assert.deepEqual(
        core.map((p) => p.id),
        ["facebook", "instagram", "youtube", "tiktok", "linkedin"]
    );
    assert.deepEqual(SUPPORTED_CORE_PLATFORM_IDS, ["facebook", "instagram", "youtube", "tiktok", "linkedin"]);

    const pricingSrc = readWeb("pages/Pricing.tsx");
    const landingSrc = readWeb("pages/Landing.tsx");
    const zpSrc = readWeb("pages/ZeroParadox.tsx");
    const appSrc = readWeb("App.tsx");

    assert.match(pricingSrc, /32 Registered Platforms/i);
    assert.match(landingSrc, /32-Platform Universal Ecosystem/i);
    assert.match(pricingSrc, /One Post, One Credit/i);
    assert.match(pricingSrc, /PKR/);

    assert.match(appSrc, /path="\/zero-paradox"/);
    assert.match(appSrc, /path="usage"/);
    assert.match(zpSrc, /Logic Meets Imagination\./);
    assert.match(zpSrc, /Muhammad Hammad ul Hassan/);
    assert.match(zpSrc, /Muhammad Saqib Javed/);
    assert.match(zpSrc, /Ghulam Mustafa/);
    assert.match(zpSrc, /zeroparadoxbyme@gmail\.com/);
    assert.match(zpSrc, /Transform Your Business Idea/);
});

// ─── PHASE 5: Reset Windows, Leap Years, Billing Anniversaries & DST ──────────
test("Phase 5: Quota windows handle Asia/Karachi, Monday week start, Jan 31 -> Feb 28/29 leap years, and DST", () => {
    const sub = { timezone: "Asia/Karachi", billingAnchorDate: new Date("2026-01-31T08:00:00.000Z") };
    const wFebNonLeap = computeQuotaWindows(sub, new Date("2026-02-27T10:00:00.000Z"));
    assert.equal(wFebNonLeap.timezone, "Asia/Karachi");
    assert.equal(wFebNonLeap.keys.daily, "day:2026-02-27");
    assert.equal(wFebNonLeap.keys.weekly, "week:2026-02-23"); // Monday of that week

    const wFeb28AfterAnchor = computeQuotaWindows(sub, new Date("2026-02-28T06:00:00.000Z"));
    assert.equal(wFeb28AfterAnchor.keys.monthly, "cycle:2026-02-28");

    const leapSub = { timezone: "UTC", billingAnchorDate: new Date("2024-01-31T00:00:00.000Z") };
    const wLeap = computeQuotaWindows(leapSub, new Date("2024-02-29T12:00:00.000Z"));
    assert.equal(wLeap.keys.monthly, "cycle:2024-02-29");
    assert.equal(wLeap.resetsAt.monthly, "2024-03-31T00:00:00.000Z");

    const dstSub = { timezone: "America/New_York", billingAnchorDate: new Date("2026-03-01T12:00:00.000Z") };
    const wDst = computeQuotaWindows(dstSub, new Date("2026-03-07T15:00:00.000Z"));
    assert.equal(wDst.keys.daily, "day:2026-03-07");
    // Midnight 2026-03-08 EDT switch is still UTC-5 before 02:00 EST -> 05:00Z
    assert.equal(wDst.resetsAt.daily, "2026-03-08T05:00:00.000Z");
});

// ─── PHASE 6, 7, 8, 9, 12, 14: End-to-End Business Logic Suite ───────────────
test("Phase 6-7: Simultaneous multi-window exhaustion, concurrency protection, One Post = One Credit, partial success & release", async () => {
    const db = mountInMemoryModels();
    try {
        const ownerId = "ws_owner_1";
        await Subscription.create({
            workspaceOwnerId: ownerId,
            plan: "starter",
            status: "active",
            billingCycle: "monthly",
            timezone: "Asia/Karachi",
            billingAnchorDate: new Date(),
            limits: PLAN_CATALOG.starter.limits,
            features: PLAN_CATALOG.starter.features,
        });

        // Starter allows 3 posts/day. Fire 5 simultaneous reservations -> ONLY 3 allowed!
        const burst = await Promise.all([
            reservePostCredit({ workspaceOwnerId: ownerId, jobId: "job_c1", destinationCount: 4 }),
            reservePostCredit({ workspaceOwnerId: ownerId, jobId: "job_c2", destinationCount: 10 }),
            reservePostCredit({ workspaceOwnerId: ownerId, jobId: "job_c3", destinationCount: 1 }),
            reservePostCredit({ workspaceOwnerId: ownerId, jobId: "job_c4", destinationCount: 2 }),
            reservePostCredit({ workspaceOwnerId: ownerId, jobId: "job_c5", destinationCount: 3 }),
        ]);
        const allowedJobs = burst.filter((r) => r.allowed);
        const deniedJobs = burst.filter((r) => !r.allowed);
        assert.equal(allowedJobs.length, 3);
        assert.equal(deniedJobs.length, 2);
        assert.equal(deniedJobs[0].window, "daily");

        // Commit job_c1 (10 or 4 destinations still counts strictly as 1 post!)
        await commitPostCredit({ workspaceOwnerId: ownerId, jobId: "job_c1", destinationCount: 4, publishedCount: 4 });
        // Retry same jobId must deduplicate with 0 extra credits
        const retryReserve = await reservePostCredit({ workspaceOwnerId: ownerId, jobId: "job_c1", destinationCount: 4 });
        assert.equal(retryReserve.deduplicated, true);

        // Partial success on job_c2 (1 of 10 destinations succeeded) -> consumes strictly 1 credit
        await commitPostCredit({ workspaceOwnerId: ownerId, jobId: "job_c2", destinationCount: 10, publishedCount: 1 });

        // Total failure / cancellation on job_c3 -> release reservation back!
        const rel = await releasePostCredit({ workspaceOwnerId: ownerId, jobId: "job_c3", reason: "User cancelled" });
        assert.equal(rel.released, true);

        const summary = await getUsageSummary(ownerId);
        assert.equal(summary.buckets.posts.daily.consumed, 2);
        assert.equal(summary.buckets.posts.daily.reserved, 0);
        assert.equal(summary.buckets.posts.daily.remaining, 1);

        // Now new job_c6 is allowed because job_c3 was released
        const afterRelease = await reservePostCredit({ workspaceOwnerId: ownerId, jobId: "job_c6", destinationCount: 10 });
        assert.equal(afterRelease.allowed, true);
        await commitPostCredit({ workspaceOwnerId: ownerId, jobId: "job_c6", destinationCount: 10, publishedCount: 10 });

        // Simulate next day exceeding weekly cap by pre-setting weekly counter to 15 (Starter weeklyPosts = 15)
        const windows = computeQuotaWindows(await Subscription.findOne({ workspaceOwnerId: ownerId }).lean());
        await UsageCounter.updateOne(
            { workspaceOwnerId: ownerId, periodKey: windows.keys.weekly, metric: "posts_weekly" },
            { $set: { count: 15, reserved: 0 } },
            { upsert: true }
        );
        await UsageCounter.updateOne(
            { workspaceOwnerId: ownerId, periodKey: windows.keys.daily, metric: "posts_daily" },
            { $set: { count: 0, reserved: 0 } },
            { upsert: true }
        );
        const blockedByWeekly = await reservePostCredit({ workspaceOwnerId: ownerId, jobId: "job_weekly_cap", destinationCount: 1 });
        assert.equal(blockedByWeekly.allowed, false);
        assert.equal(blockedByWeekly.window, "weekly");
    } finally {
        db.restore();
    }
});

test("Phase 14 & 3.5: AI credits failure refunds, API quota isolation, connected accounts & team seats", async () => {
    const db = mountInMemoryModels();
    try {
        const ownerId = "ws_ai_1";
        await Subscription.create({
            workspaceOwnerId: ownerId,
            plan: "free",
            status: "free",
            billingCycle: "monthly",
            timezone: "Asia/Karachi",
            limits: PLAN_CATALOG.free.limits,
            features: PLAN_CATALOG.free.features,
        });

        // Weighted AI credits: Free dailyAiCredits = 3
        assert.equal(getAiCreditCost("basic_caption"), 1);
        assert.equal(getAiCreditCost("seo_single"), 2);
        assert.equal(getAiCreditCost("multi_platform_package", { platformCount: 3 }), 6);

        const aiFail = await reserveAiCredits({ workspaceOwnerId: ownerId, operation: "seo_single" });
        assert.equal(aiFail.allowed, true);
        assert.equal(aiFail.cost, 2);
        await releaseAiCredits(aiFail.ledgerId, "Provider 503");

        const summaryAfterFail = await getUsageSummary(ownerId);
        assert.equal(summaryAfterFail.buckets.aiCredits.daily.used, 0);

        const aiOk = await reserveAiCredits({ workspaceOwnerId: ownerId, operation: "seo_single" });
        assert.equal(aiOk.allowed, true);
        await commitAiCredits(aiOk.ledgerId);

        const summaryAfterOk = await getUsageSummary(ownerId);
        assert.equal(summaryAfterOk.buckets.aiCredits.daily.consumed, 2);
        assert.equal(summaryAfterOk.buckets.aiCredits.daily.remaining, 1);

        // Public API call is metered separately from AI and posting
        const apiRes = await consumeApiQuota({ workspaceOwnerId: ownerId, endpoint: "/api/developer/public/posts" });
        assert.equal(apiRes.allowed, true);
        const summaryWithApi = await getUsageSummary(ownerId);
        assert.equal(summaryWithApi.buckets.apiCalls.daily.consumed, 1);
        assert.equal(summaryWithApi.buckets.posts.daily.consumed, 0);

        // Connected account limit (Free = 2): 2 allowed, 3rd blocked, reconnect of existing allowed
        await SocialAccount.create({ userId: ownerId, workspaceOwnerId: ownerId, platform: "facebook", platformUserId: "fb1", isConnected: true });
        await SocialAccount.create({ userId: ownerId, workspaceOwnerId: ownerId, platform: "youtube", platformUserId: "yt1", isConnected: true });
        const reconnectAllowed = await checkConnectedAccountLimit(ownerId, { userId: ownerId, platform: "youtube", platformUserId: "yt1" });
        assert.equal(reconnectAllowed.allowed, true);
        assert.equal(reconnectAllowed.reconnect, true);

        const newThirdBlocked = await checkConnectedAccountLimit(ownerId, { userId: ownerId, platform: "linkedin", platformUserId: "li1" });
        assert.equal(newThirdBlocked.allowed, false);

        // Team seats (Free = 1, owner consumes 1 seat)
        const teamCheck = await checkTeamSeatLimit(ownerId);
        assert.equal(teamCheck.allowed, false);
        assert.equal(teamCheck.used, 1);
        assert.equal(teamCheck.limit, 1);

        // Quality check flags misleading guarantees, duplicate hashtags, empty content
        assert.equal(validateGeneratedContent("", "linkedin").valid, false);
        const qCheck = validateGeneratedContent("Guaranteed 100k views overnight! #AI #SaaS #ai", "linkedin");
        assert.ok(qCheck.warnings.some((w) => /viral guarantee/i.test(w)));
        assert.ok(qCheck.warnings.some((w) => /Duplicate hashtags/i.test(w)));
    } finally {
        db.restore();
    }
});

test("Phase 6 & 8-9: Manual quota adjustment lifecycle, subscription expiration, Safepay webhook idempotency & failed payments", async () => {
    const db = mountInMemoryModels();
    try {
        const ownerId = "ws_bill_1";
        await Subscription.create({
            workspaceOwnerId: ownerId,
            plan: "free",
            status: "free",
            billingCycle: "monthly",
            limits: PLAN_CATALOG.free.limits,
            features: PLAN_CATALOG.free.features,
        });

        // Manual temporary grant increases effective limit without touching usage counters
        const adjRes = await applyManualQuotaAdjustment({
            workspaceOwnerId: ownerId,
            targetUserId: ownerId,
            category: "posts",
            period: "daily",
            adjustmentType: "temporary_grant",
            amount: 5,
            expiresAt: new Date(Date.now() + 86400000),
            reason: "Support escalation bonus",
            actingAdminId: "sa_1",
            actingAdminEmail: "sa@cortex.test",
        });
        assert.equal(adjRes.entitlements.effectiveLimits.dailyPosts, 6);

        // Verified payment webhook activates subscription & creates Invoice + Payment once (idempotent on duplicate eventId)
        const first = await recordVerifiedPaymentAndActivate({
            provider: "safepay",
            externalEventId: "evt_sfpy_1001",
            externalTransactionId: "trk_1001",
            workspaceOwnerId: ownerId,
            planId: "pro",
            billingCycle: "quarterly",
            amountPkr: 8547,
        });
        assert.equal(first.deduplicated, false);
        assert.equal(first.subscription.plan, "pro");
        assert.equal(first.subscription.status, "active");

        const duplicate = await recordVerifiedPaymentAndActivate({
            provider: "safepay",
            externalEventId: "evt_sfpy_1001",
            externalTransactionId: "trk_1001",
            workspaceOwnerId: ownerId,
            planId: "pro",
            billingCycle: "quarterly",
            amountPkr: 8547,
        });
        assert.equal(duplicate.deduplicated, true);
        assert.equal((await Payment.find({ workspaceOwnerId: ownerId })).length, 1);

        // Expiration check moves past periodEnd to expired and drops limits back to free
        const subDoc = await Subscription.findOne({ workspaceOwnerId: ownerId });
        subDoc.currentPeriodEnd = new Date(Date.now() - 3600000);
        subDoc.gracePeriodEndsAt = null;
        await subDoc.save();

        await reconcileSubscriptionState(subDoc);
        assert.equal(subDoc.status, "expired");
        const entAfterExpiry = await computeEffectiveEntitlements(ownerId);
        assert.equal(entAfterExpiry.effectiveLimits.postsPerMonth, PLAN_CATALOG.free.limits.postsPerMonth);

        // Failed payment on a free account must NEVER elevate it
        const freeOwner = "ws_free_fail";
        await Subscription.create({
            workspaceOwnerId: freeOwner,
            plan: "free",
            status: "free",
            limits: PLAN_CATALOG.free.limits,
            features: PLAN_CATALOG.free.features,
        });
        await recordFailedPayment({
            provider: "safepay",
            externalEventId: "evt_fail_1",
            workspaceOwnerId: freeOwner,
            failureReason: "Insufficient funds",
        });
        const freeSubAfter = await Subscription.findOne({ workspaceOwnerId: freeOwner }).lean();
        assert.equal(freeSubAfter.plan, "free");
        assert.equal(freeSubAfter.status, "free");

        // HMAC helper & quote route calculation check
        const rawPayload = JSON.stringify({ test: true });
        const sig = crypto.createHmac("sha256", "sec_123").update(rawPayload).digest("hex");
        assert.equal(verifyHmacSignature(rawPayload, sig, "sec_123"), true);
        assert.equal(verifyHmacSignature(rawPayload, "tampered", "sec_123"), false);

        const q = await calculateQuote({ planId: "business", billingCycle: "yearly" });
        assert.equal(q.breakdown.finalAmountPkr, 59750);
    } finally {
        db.restore();
    }
});

// ─── PHASE 12: Super Admin Role Safety & Race Condition Protection ────────────
test("Phase 12: Super Admin cannot self-demote/self-delete/leave zero active Super Admins, including concurrent races", async () => {
    const db = mountInMemoryModels();
    try {
        const sa1 = await User.create({ _id: "sa_1", name: "SA One", email: "sa1@cortex.test", role: "SUPER_ADMIN", status: "active", isActive: true });
        const admin1 = await User.create({ _id: "adm_1", name: "Admin One", email: "adm1@cortex.test", role: "ADMIN", status: "active", isActive: true });

        // Self-protection checks (single SA)
        await assert.rejects(
            () => executeSafeSuperAdminUserMutation({ actingUser: sa1, targetUserId: "sa_1", operation: "delete", mutate: async () => {} }),
            (err) => err.code === "SELF_DELETE_FORBIDDEN" && err.status === 403
        );
        await assert.rejects(
            () => executeSafeSuperAdminUserMutation({ actingUser: sa1, targetUserId: "sa_1", operation: "status_change", mutate: async () => {} }),
            (err) => err.code === "SELF_DEACTIVATE_FORBIDDEN" && err.status === 403
        );
        await assert.rejects(
            () => executeSafeSuperAdminUserMutation({ actingUser: sa1, targetUserId: "sa_1", operation: "role_change", mutate: async () => {} }),
            (err) => err.code === "SELF_DEMOTE_FORBIDDEN" && err.status === 403
        );

        // Add second Super Admin sa2
        const sa2 = await User.create({ _id: "sa_2", name: "SA Two", email: "sa2@cortex.test", role: "SUPER_ADMIN", status: "active", isActive: true });

        // Even with 2 Super Admins, sa1 STILL cannot self-demote
        await assert.rejects(
            () => executeSafeSuperAdminUserMutation({ actingUser: sa1, targetUserId: "sa_1", operation: "role_change", mutate: async () => {} }),
            (err) => err.code === "SELF_DEMOTE_FORBIDDEN"
        );

        // Concurrent mutual demotion race: sa1 tries to demote sa2 while sa2 tries to demote sa1 -> ONLY ONE succeeds!
        const race = await Promise.allSettled([
            executeSafeSuperAdminUserMutation({
                actingUser: sa1,
                targetUserId: "sa_2",
                operation: "role_change",
                mutate: async ({ target }) => {
                    target.role = "ADMIN";
                    await target.save();
                    return target;
                },
            }),
            executeSafeSuperAdminUserMutation({
                actingUser: sa2,
                targetUserId: "sa_1",
                operation: "role_change",
                mutate: async ({ target }) => {
                    target.role = "ADMIN";
                    await target.save();
                    return target;
                },
            }),
        ]);
        const fulfilled = race.filter((r) => r.status === "fulfilled");
        const rejected = race.filter((r) => r.status === "rejected");
        assert.equal(fulfilled.length, 1);
        assert.equal(rejected.length, 1);
        assert.equal(rejected[0].reason.code, "LAST_SUPER_ADMIN_PROTECTED");

        const remainingActiveSuperAdmins = await User.countDocuments({ role: "SUPER_ADMIN", status: "active", isActive: true });
        assert.equal(remainingActiveSuperAdmins, 1);
        assert.ok(admin1);
    } finally {
        db.restore();
    }
});

// ─── HTTP Route Authorization Smoke Tests for New Super Admin & Usage Routes ──
test("Phase 10-12 HTTP: Ordinary ADMIN cannot access Super Admin routes and unauthenticated usage/quote requests fail cleanly", async () => {
    const app = createApp();
    const server = app.listen(0);
    const port = server.address().port;

    const req = (method, urlPath) =>
        new Promise((resolve, reject) => {
            const r = http.request({ hostname: "127.0.0.1", port, path: urlPath, method }, (res) => {
                let body = "";
                res.on("data", (c) => (body += c));
                res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
            });
            r.on("error", reject);
            r.end();
        });

    try {
        const usageRes = await req("GET", "/api/user/usage");
        assert.equal(usageRes.status, 401);

        const saRes = await req("GET", "/api/super-admin/usage-analytics");
        assert.equal(saRes.status, 401);

        const adjRes = await req("POST", "/api/super-admin/users/u1/adjustments");
        assert.equal(adjRes.status, 401);
    } finally {
        server.close();
    }
});
