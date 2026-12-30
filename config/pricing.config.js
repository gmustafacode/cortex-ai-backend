/**
 * Single authoritative source of truth for:
 * - Supported 5 core social platforms & capability registry
 * - PKR launch pricing structure (Free, Starter, Pro, Business, Agency, Enterprise)
 * - Billing durations & discounts (Monthly 0%, Quarterly 5%, Half-yearly 10%, Yearly 17%)
 * - Daily / Weekly / Monthly / Yearly publishing, AI credit, API call quotas
 * - Connected account & team seat entitlements
 * - Configurable AI credit consumption policy
 */

export const PRICING_CURRENCY = "PKR";
export const DEFAULT_BILLING_TIMEZONE = "Asia/Karachi";
export const PLAN_CATALOG_VERSION = "2026.12.v1";

/**
 * Five genuinely targeted, supported core social platforms for Cortex AI.
 * Additional legacy/extended adapters remain registered in integrations/registry.js
 * for backward compatibility, while customer-facing pricing and capabilities advertise
 * only these five verified core integrations.
 */
export const SUPPORTED_CORE_PLATFORMS = Object.freeze([
    {
        id: "facebook",
        label: "Facebook",
        description: "Publish text, images, videos, Reels, and links to Facebook Pages.",
        capabilities: {
            auth: true,
            accountConnection: true,
            text: true,
            image: true,
            video: true,
            multiMedia: false,
            reels: true,
            scheduling: true,
            statusRetrieval: true,
            analytics: true,
        },
        envKeys: ["FACEBOOK_APP_ID", "FACEBOOK_APP_SECRET"],
        isConfigured: () => Boolean(process.env.FACEBOOK_APP_ID && process.env.FACEBOOK_APP_SECRET),
    },
    {
        id: "instagram",
        label: "Instagram",
        description: "Publish photos, videos, Reels, and carousels to Instagram Business/Creator accounts.",
        capabilities: {
            auth: true,
            accountConnection: true,
            text: false,
            image: true,
            video: true,
            multiMedia: true,
            reels: true,
            scheduling: true,
            statusRetrieval: true,
            analytics: true,
        },
        envKeys: ["INSTAGRAM_APP_ID", "INSTAGRAM_APP_SECRET"],
        isConfigured: () => Boolean(process.env.INSTAGRAM_APP_ID && process.env.INSTAGRAM_APP_SECRET),
    },
    {
        id: "youtube",
        label: "YouTube",
        description: "Upload videos and Shorts with chunked resumable upload, SEO metadata, custom thumbnails, and playlists.",
        capabilities: {
            auth: true,
            accountConnection: true,
            text: false,
            image: false,
            video: true,
            multiMedia: false,
            shorts: true,
            scheduling: true,
            statusRetrieval: true,
            analytics: true,
        },
        envKeys: ["YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET", "YOUTUBE_REDIRECT_URI"],
        isConfigured: () => Boolean(process.env.YOUTUBE_CLIENT_ID && process.env.YOUTUBE_CLIENT_SECRET && process.env.YOUTUBE_REDIRECT_URI),
    },
    {
        id: "tiktok",
        label: "TikTok",
        description: "Publish videos and photos with privacy, comment, duet, stitch, and cover settings.",
        capabilities: {
            auth: true,
            accountConnection: true,
            text: false,
            image: true,
            video: true,
            multiMedia: true,
            scheduling: true,
            statusRetrieval: true,
            analytics: true,
        },
        envKeys: ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET", "TIKTOK_REDIRECT_URI"],
        isConfigured: () => Boolean(process.env.TIKTOK_CLIENT_KEY && process.env.TIKTOK_CLIENT_SECRET && process.env.TIKTOK_REDIRECT_URI),
    },
    {
        id: "linkedin",
        label: "LinkedIn",
        description: "Publish text, images, videos, PDF documents, and articles to personal or organization profiles.",
        capabilities: {
            auth: true,
            accountConnection: true,
            text: true,
            image: true,
            video: true,
            multiMedia: false,
            documents: true,
            scheduling: true,
            statusRetrieval: true,
            analytics: true,
        },
        envKeys: ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"],
        isConfigured: () => Boolean(process.env.LINKEDIN_CLIENT_ID && process.env.LINKEDIN_CLIENT_SECRET),
    },
]);

export const SUPPORTED_CORE_PLATFORM_IDS = Object.freeze(SUPPORTED_CORE_PLATFORMS.map((p) => p.id));

export function getCorePlatformRegistry() {
    return SUPPORTED_CORE_PLATFORMS.map((p) => ({
        id: p.id,
        label: p.label,
        description: p.description,
        capabilities: { ...p.capabilities },
        configured: p.isConfigured(),
        envKeys: p.envKeys,
    }));
}

export const BILLING_DURATIONS = Object.freeze({
    monthly: { id: "monthly", label: "Monthly", months: 1, discountPercent: 0 },
    quarterly: { id: "quarterly", label: "Quarterly (3 Months)", months: 3, discountPercent: 5 },
    half_yearly: { id: "half_yearly", label: "Half-Yearly (6 Months)", months: 6, discountPercent: 10 },
    yearly: { id: "yearly", label: "Yearly (12 Months)", months: 12, discountPercent: 17 },
});

/**
 * Configurable AI credit consumption policy (credits != raw LLM requests).
 * Failed requests producing no usable output never deduct credits.
 */
export const AI_CREDIT_COSTS = Object.freeze({
    basic_caption: 1,
    refine_copy: 1,
    hashtags: 1,
    topic_suggestions: 1,
    seo_single: 2,
    platform_post_package: 2,
    weekly_plan: 5,
    policy_check: 0,
});

export function getAiCreditCost(operation, { platformCount = 1 } = {}) {
    if (operation === "multi_platform_package") {
        const count = Math.max(1, Number(platformCount) || 1);
        return Math.max(AI_CREDIT_COSTS.platform_post_package, count * 2);
    }
    return Object.prototype.hasOwnProperty.call(AI_CREDIT_COSTS, operation)
        ? AI_CREDIT_COSTS[operation]
        : 1;
}

/**
 * Integer PKR billing calculation from base monthly price and duration discount.
 */
export function calculateBillingPrice(baseMonthlyPkr, billingCycle = "monthly", options = {}) {
    const duration = BILLING_DURATIONS[billingCycle] || BILLING_DURATIONS.monthly;
    const base = Math.max(0, Math.round(Number(options.customPricePkr ?? baseMonthlyPkr) || 0));
    const originalTotalPkr = base * duration.months;
    const discountPercent = duration.discountPercent;
    const exactDiscounted = originalTotalPkr * (1 - discountPercent / 100);
    const afterDurationPkr = Math.round(exactDiscounted);
    const durationDiscountPkr = originalTotalPkr - afterDurationPkr;

    let couponDiscountPkr = 0;
    const coupon = options.coupon;
    if (coupon && coupon.isActive !== false) {
        if (coupon.discountType === "percent") {
            couponDiscountPkr = Math.min(afterDurationPkr, Math.round(afterDurationPkr * (Number(coupon.discountValue || 0) / 100)));
        } else if (coupon.discountType === "fixed_pkr") {
            couponDiscountPkr = Math.min(afterDurationPkr, Math.round(Number(coupon.discountValue || 0)));
        } else if (coupon.discountType === "fixed_cents") {
            couponDiscountPkr = Math.min(afterDurationPkr, Math.round(Number(coupon.discountValue || 0) / 100));
        }
    }

    const subtotalPkr = Math.max(0, afterDurationPkr - couponDiscountPkr);
    const taxRate = Math.max(0, Number(options.taxRate ?? process.env.BILLING_TAX_RATE_PERCENT ?? 0) || 0);
    const taxPkr = taxRate > 0 ? Math.round(subtotalPkr * (taxRate / 100)) : 0;
    const finalAmountPkr = subtotalPkr + taxPkr;
    const monthlyEquivalentPkr = Math.round(finalAmountPkr / duration.months);

    const startDate = options.startDate ? new Date(options.startDate) : new Date();
    const renewalDate = new Date(startDate);
    renewalDate.setUTCMonth(renewalDate.getUTCMonth() + duration.months);

    return {
        currency: PRICING_CURRENCY,
        baseMonthlyPkr: base,
        billingCycle: duration.id,
        durationLabel: duration.label,
        months: duration.months,
        originalTotalPkr,
        discountPercent,
        discountAmountPkr: durationDiscountPkr,
        couponDiscountPkr,
        taxRatePercent: taxRate,
        taxAmountPkr: taxPkr,
        finalAmountPkr,
        monthlyEquivalentPkr,
        startDate: startDate.toISOString(),
        renewalDate: renewalDate.toISOString(),
    };
}

function buildPlanRecord(spec, sortOrder) {
    const quarterly = calculateBillingPrice(spec.priceMonthlyPkr, "quarterly").finalAmountPkr;
    const halfYearly = calculateBillingPrice(spec.priceMonthlyPkr, "half_yearly").finalAmountPkr;
    const yearly = calculateBillingPrice(spec.priceMonthlyPkr, "yearly").finalAmountPkr;
    return {
        id: spec.id,
        name: spec.name,
        description: spec.description,
        tier: spec.tier,
        version: PLAN_CATALOG_VERSION,
        currency: PRICING_CURRENCY,
        isCustom: Boolean(spec.isCustom),
        isPopular: Boolean(spec.isPopular),
        sortOrder,
        isActive: true,
        isPublic: true,
        priceMonthlyPkr: spec.priceMonthlyPkr,
        priceQuarterlyPkr: spec.isCustom ? null : quarterly,
        priceHalfYearlyPkr: spec.isCustom ? null : halfYearly,
        priceYearlyPkr: spec.isCustom ? null : yearly,
        // Keep legacy cent fields synced to PKR*100 for backward-compatible reads
        priceMonthlyCents: spec.priceMonthlyPkr * 100,
        priceYearlyCents: yearly * 100,
        allowedPlatforms: [...SUPPORTED_CORE_PLATFORM_IDS],
        limits: { ...spec.limits },
        features: { ...spec.features },
    };
}

export const PLAN_CATALOG = Object.freeze({
    free: buildPlanRecord({
        id: "free",
        name: "Free",
        tier: "free",
        description: "Get started with essential publishing and AI captions across 5 core platforms.",
        priceMonthlyPkr: 0,
        limits: {
            dailyPosts: 1,
            weeklyPosts: 3,
            postsPerMonth: 10,
            yearlyPosts: 120,
            dailyAiCredits: 3,
            weeklyAiCredits: 10,
            aiCallsPerMonth: 30,
            yearlyAiCredits: 360,
            dailyApiCalls: 300,
            weeklyApiCalls: 1500,
            monthlyApiCalls: 5000,
            yearlyApiCalls: 60000,
            socialAccounts: 2,
            teamMembers: 1,
            storageMb: 500,
            scheduledPosts: 10,
            automations: 1,
            unlimitedPosts: false,
            unlimitedAi: false,
        },
        features: {
            analytics: true,
            advancedAnalytics: false,
            aiStudio: true,
            advancedSeo: false,
            scheduling: true,
            teamCollaboration: false,
            approvalWorkflows: true,
            apiAccess: true,
            imageGeneration: false,
            videoGeneration: false,
            webhooks: 1,
            whiteLabelReports: false,
        },
    }, 0),
    starter: buildPlanRecord({
        id: "starter",
        name: "Starter",
        tier: "starter",
        description: "For solo creators and small businesses publishing consistently.",
        priceMonthlyPkr: 1499,
        limits: {
            dailyPosts: 3,
            weeklyPosts: 15,
            postsPerMonth: 50,
            yearlyPosts: 600,
            dailyAiCredits: 15,
            weeklyAiCredits: 60,
            aiCallsPerMonth: 200,
            yearlyAiCredits: 2400,
            dailyApiCalls: 1000,
            weeklyApiCalls: 5000,
            monthlyApiCalls: 15000,
            yearlyApiCalls: 180000,
            socialAccounts: 4,
            teamMembers: 2,
            storageMb: 2048,
            scheduledPosts: 50,
            automations: 3,
            unlimitedPosts: false,
            unlimitedAi: false,
        },
        features: {
            analytics: true,
            advancedAnalytics: false,
            aiStudio: true,
            advancedSeo: true,
            scheduling: true,
            teamCollaboration: true,
            approvalWorkflows: true,
            apiAccess: true,
            imageGeneration: false,
            videoGeneration: false,
            webhooks: 3,
            whiteLabelReports: false,
        },
    }, 1),
    pro: buildPlanRecord({
        id: "pro",
        name: "Pro",
        tier: "pro",
        isPopular: true,
        description: "For growing brands and marketers scaling multi-account campaigns.",
        priceMonthlyPkr: 2999,
        limits: {
            dailyPosts: 8,
            weeklyPosts: 40,
            postsPerMonth: 200,
            yearlyPosts: 2400,
            dailyAiCredits: 60,
            weeklyAiCredits: 250,
            aiCallsPerMonth: 800,
            yearlyAiCredits: 9600,
            dailyApiCalls: 3000,
            weeklyApiCalls: 15000,
            monthlyApiCalls: 50000,
            yearlyApiCalls: 600000,
            socialAccounts: 8,
            teamMembers: 5,
            storageMb: 5120,
            scheduledPosts: 200,
            automations: 10,
            unlimitedPosts: false,
            unlimitedAi: false,
        },
        features: {
            analytics: true,
            advancedAnalytics: true,
            aiStudio: true,
            advancedSeo: true,
            scheduling: true,
            teamCollaboration: true,
            approvalWorkflows: true,
            apiAccess: true,
            imageGeneration: false,
            videoGeneration: false,
            webhooks: 10,
            whiteLabelReports: false,
        },
    }, 2),
    business: buildPlanRecord({
        id: "business",
        name: "Business",
        tier: "business",
        description: "For established companies managing multiple brands and approval teams.",
        priceMonthlyPkr: 5999,
        limits: {
            dailyPosts: 25,
            weeklyPosts: 125,
            postsPerMonth: 750,
            yearlyPosts: 9000,
            dailyAiCredits: 250,
            weeklyAiCredits: 1000,
            aiCallsPerMonth: 3000,
            yearlyAiCredits: 36000,
            dailyApiCalls: 10000,
            weeklyApiCalls: 50000,
            monthlyApiCalls: 150000,
            yearlyApiCalls: 1800000,
            socialAccounts: 20,
            teamMembers: 10,
            storageMb: 25600,
            scheduledPosts: 750,
            automations: 25,
            unlimitedPosts: false,
            unlimitedAi: false,
        },
        features: {
            analytics: true,
            advancedAnalytics: true,
            aiStudio: true,
            advancedSeo: true,
            scheduling: true,
            teamCollaboration: true,
            approvalWorkflows: true,
            apiAccess: true,
            imageGeneration: false,
            videoGeneration: false,
            webhooks: 25,
            whiteLabelReports: true,
        },
    }, 3),
    agency: buildPlanRecord({
        id: "agency",
        name: "Agency",
        tier: "pro",
        description: "For digital agencies managing large client portfolios at scale.",
        priceMonthlyPkr: 9999,
        limits: {
            dailyPosts: 60,
            weeklyPosts: 300,
            postsPerMonth: 2000,
            yearlyPosts: 24000,
            dailyAiCredits: 600,
            weeklyAiCredits: 2500,
            aiCallsPerMonth: 8000,
            yearlyAiCredits: 96000,
            dailyApiCalls: 25000,
            weeklyApiCalls: 125000,
            monthlyApiCalls: 400000,
            yearlyApiCalls: 4800000,
            socialAccounts: 50,
            teamMembers: 25,
            storageMb: 51200,
            scheduledPosts: 2000,
            automations: 60,
            unlimitedPosts: false,
            unlimitedAi: false,
        },
        features: {
            analytics: true,
            advancedAnalytics: true,
            aiStudio: true,
            advancedSeo: true,
            scheduling: true,
            teamCollaboration: true,
            approvalWorkflows: true,
            apiAccess: true,
            imageGeneration: false,
            videoGeneration: false,
            webhooks: 50,
            whiteLabelReports: true,
        },
    }, 4),
    enterprise: buildPlanRecord({
        id: "enterprise",
        name: "Enterprise",
        tier: "enterprise",
        isCustom: true,
        description: "Starting at Rs. 24,999/month with negotiated pricing and custom entitlements.",
        priceMonthlyPkr: 24999,
        limits: {
            dailyPosts: null,
            weeklyPosts: null,
            postsPerMonth: 10000,
            yearlyPosts: 120000,
            dailyAiCredits: null,
            weeklyAiCredits: null,
            aiCallsPerMonth: 50000,
            yearlyAiCredits: 600000,
            dailyApiCalls: null,
            weeklyApiCalls: null,
            monthlyApiCalls: 1000000,
            yearlyApiCalls: 12000000,
            socialAccounts: 250,
            teamMembers: 100,
            storageMb: 256000,
            scheduledPosts: 10000,
            automations: 250,
            unlimitedPosts: false,
            unlimitedAi: false,
        },
        features: {
            analytics: true,
            advancedAnalytics: true,
            aiStudio: true,
            advancedSeo: true,
            scheduling: true,
            teamCollaboration: true,
            approvalWorkflows: true,
            apiAccess: true,
            imageGeneration: false,
            videoGeneration: false,
            webhooks: 200,
            whiteLabelReports: true,
        },
    }, 5),
});

export function buildPlanSnapshot(planDef, billingCycle = "monthly", customPricePkr = null) {
    const pricing = calculateBillingPrice(planDef.priceMonthlyPkr ?? Math.round((planDef.priceMonthlyCents || 0) / 100), billingCycle, {
        customPricePkr,
    });
    return {
        planId: planDef.id,
        planName: planDef.name,
        version: planDef.version || PLAN_CATALOG_VERSION,
        currency: PRICING_CURRENCY,
        billingCycle: pricing.billingCycle,
        baseMonthlyPkr: pricing.baseMonthlyPkr,
        discountPercent: pricing.discountPercent,
        finalAmountPkr: pricing.finalAmountPkr,
        limits: { ...(planDef.limits || {}) },
        features: { ...(planDef.features || {}) },
        capturedAt: new Date().toISOString(),
    };
}
