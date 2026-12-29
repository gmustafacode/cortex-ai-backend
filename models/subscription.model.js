import mongoose from "mongoose";

const invoiceSchema = new mongoose.Schema(
    {
        invoiceNumber: { type: String, required: true },
        amountCents: { type: Number, required: true },
        currency: { type: String, default: "usd" },
        status: { type: String, enum: ["paid", "open", "void", "failed"], default: "paid" },
        externalId: { type: String, default: null },
        hostedUrl: { type: String, default: null },
        issuedAt: { type: Date, default: Date.now },
    },
    { _id: true }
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
            enum: ["active", "trialing", "past_due", "canceled", "incomplete", "expired"],
            default: "active",
            index: true,
        },
        billingCycle: { type: String, enum: ["monthly", "yearly", "complimentary"], default: "monthly" },
        paymentProvider: { type: String, enum: ["paddle", "safepay", "stripe", "manual", "complimentary"], default: "paddle" },
        paddleCustomerId: { type: String, default: null, index: true },
        paddleSubscriptionId: { type: String, default: null, index: true },
        safepayTrackerId: { type: String, default: null, index: true },
        stripeCustomerId: { type: String, default: null, index: true },
        stripeSubscriptionId: { type: String, default: null, index: true },
        trialEndsAt: { type: Date, default: null },
        currentPeriodStart: { type: Date, default: Date.now },
        currentPeriodEnd: { type: Date, default: () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) },
        cancelAtPeriodEnd: { type: Boolean, default: false },
        isComplimentary: { type: Boolean, default: false },
        grantedByAdmin: { type: String, default: null },
        customPricingCents: { type: Number, default: null },
        // Genuine unlimited posting & AI override flags (Super Admin controlled)
        unlimitedPosts: { type: Boolean, default: false },
        unlimitedAi: { type: Boolean, default: false },
        allowedPlatforms: [{ type: String }],
        disabledPlatforms: [{ type: String }],
        limits: {
            postsPerMonth: { type: Number, default: 30 },
            dailyPosts: { type: Number, default: null },
            weeklyPosts: { type: Number, default: null },
            aiCallsPerMonth: { type: Number, default: 100 },
            socialAccounts: { type: Number, default: 4 },
            teamMembers: { type: Number, default: 2 },
            storageMb: { type: Number, default: 500 },
            scheduledPosts: { type: Number, default: 50 },
            automations: { type: Number, default: 3 },
        },
        platformLimits: { type: mongoose.Schema.Types.Mixed, default: {} },
        invoices: [invoiceSchema],
        lastSyncedAt: { type: Date, default: Date.now },
    },
    { timestamps: true }
);

export default mongoose.model("Subscription", subscriptionSchema);
