import mongoose from "mongoose";

const invoiceSchema = new mongoose.Schema(
    {
        invoiceNumber: { type: String, required: true },
        amountPkr: { type: Number, default: 0 },
        amountCents: { type: Number, required: true },
        currency: { type: String, default: "PKR" },
        status: { type: String, enum: ["paid", "open", "void", "failed", "refunded"], default: "paid" },
        externalId: { type: String, default: null },
        hostedUrl: { type: String, default: null },
        issuedAt: { type: Date, default: Date.now },
    },
    { _id: true }
);

const statusHistorySchema = new mongoose.Schema(
    {
        fromStatus: { type: String, default: null },
        toStatus: { type: String, required: true },
        reason: { type: String, default: "" },
        actorUserId: { type: String, default: null },
        at: { type: Date, default: Date.now },
    },
    { _id: false }
);

const subscriptionSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, unique: true, index: true },
        plan: {
            type: String,
            enum: ["free", "starter", "pro", "business", "agency", "enterprise", "custom"],
            default: "free",
            index: true,
        },
        status: {
            type: String,
            enum: [
                "free",
                "pending_payment",
                "active",
                "trialing",
                "past_due",
                "grace_period",
                "cancelled",
                "canceled",
                "expired",
                "suspended",
                "manually_granted",
                "manually_extended",
                "incomplete",
            ],
            default: "free",
            index: true,
        },
        billingCycle: {
            type: String,
            enum: ["monthly", "quarterly", "half_yearly", "yearly", "custom", "complimentary"],
            default: "monthly",
        },
        renewalMode: {
            type: String,
            enum: ["auto", "manual", "none"],
            default: "manual",
        },
        currency: { type: String, default: "PKR" },
        subscriptionSource: {
            type: String,
            enum: ["system", "payment", "manual_admin"],
            default: "system",
        },
        paymentProvider: {
            type: String,
            enum: ["safepay", "paddle", "stripe", "manual", "complimentary", "none"],
            default: "none",
        },
        paddleCustomerId: { type: String, default: null, index: true },
        paddleSubscriptionId: { type: String, default: null, index: true },
        safepayTrackerId: { type: String, default: null, index: true },
        stripeCustomerId: { type: String, default: null, index: true },
        stripeSubscriptionId: { type: String, default: null, index: true },
        trialEndsAt: { type: Date, default: null },
        currentPeriodStart: { type: Date, default: Date.now },
        currentPeriodEnd: { type: Date, default: () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) },
        gracePeriodEndsAt: { type: Date, default: null },
        billingAnchorDate: { type: Date, default: Date.now },
        timezone: { type: String, default: "Asia/Karachi" },
        cancelAtPeriodEnd: { type: Boolean, default: false },
        isComplimentary: { type: Boolean, default: false },
        grantedByAdmin: { type: String, default: null },
        manualReason: { type: String, default: null },
        customPricePkr: { type: Number, default: null },
        customPricingCents: { type: Number, default: null },
        planSnapshot: { type: mongoose.Schema.Types.Mixed, default: null },
        unlimitedPosts: { type: Boolean, default: false },
        unlimitedAi: { type: Boolean, default: false },
        allowedPlatforms: [{ type: String }],
        disabledPlatforms: [{ type: String }],
        features: { type: mongoose.Schema.Types.Mixed, default: {} },
        limits: {
            dailyPosts: { type: Number, default: 1 },
            weeklyPosts: { type: Number, default: 3 },
            postsPerMonth: { type: Number, default: 10 },
            yearlyPosts: { type: Number, default: 120 },
            dailyAiCredits: { type: Number, default: 3 },
            weeklyAiCredits: { type: Number, default: 10 },
            aiCallsPerMonth: { type: Number, default: 30 },
            yearlyAiCredits: { type: Number, default: 360 },
            dailyApiCalls: { type: Number, default: 300 },
            weeklyApiCalls: { type: Number, default: 1500 },
            monthlyApiCalls: { type: Number, default: 5000 },
            yearlyApiCalls: { type: Number, default: 60000 },
            socialAccounts: { type: Number, default: 2 },
            teamMembers: { type: Number, default: 1 },
            storageMb: { type: Number, default: 500 },
            scheduledPosts: { type: Number, default: 10 },
            automations: { type: Number, default: 1 },
        },
        platformLimits: { type: mongoose.Schema.Types.Mixed, default: {} },
        invoices: [invoiceSchema],
        statusHistory: [statusHistorySchema],
        lastSyncedAt: { type: Date, default: Date.now },
    },
    { timestamps: true }
);

export default mongoose.model("Subscription", subscriptionSchema);
