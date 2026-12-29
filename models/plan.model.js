import mongoose from "mongoose";

const planSchema = new mongoose.Schema(
    {
        id: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
        name: { type: String, required: true, trim: true },
        description: { type: String, default: "" },
        tier: { type: String, enum: ["free", "starter", "pro", "business", "enterprise", "custom"], default: "custom" },
        priceMonthlyCents: { type: Number, default: 0, min: 0 },
        priceYearlyCents: { type: Number, default: 0, min: 0 },
        currency: { type: String, default: "usd" },
        trialDays: { type: Number, default: 0, min: 0 },
        isActive: { type: Boolean, default: true, index: true },
        isPublic: { type: Boolean, default: true },
        sortOrder: { type: Number, default: 0 },
        limits: {
            postsPerMonth: { type: Number, default: 30 },
            dailyPosts: { type: Number, default: null },
            weeklyPosts: { type: Number, default: null },
            aiCallsPerMonth: { type: Number, default: 100 },
            socialAccounts: { type: Number, default: 5 },
            teamMembers: { type: Number, default: 2 },
            storageMb: { type: Number, default: 500 },
            scheduledPosts: { type: Number, default: 50 },
            automations: { type: Number, default: 3 },
            unlimitedPosts: { type: Boolean, default: false },
            unlimitedAi: { type: Boolean, default: false },
        },
        allowedPlatforms: [{ type: String }],
        features: {
            analytics: { type: Boolean, default: true },
            advancedAnalytics: { type: Boolean, default: false },
            aiStudio: { type: Boolean, default: true },
            imageGeneration: { type: Boolean, default: false },
            videoGeneration: { type: Boolean, default: false },
            approvalWorkflows: { type: Boolean, default: false },
            apiAccess: { type: Boolean, default: false },
            webhooks: { type: Number, default: 0 },
            whiteLabelReports: { type: Boolean, default: false },
        },
        providerIds: {
            paddleMonthlyPriceId: { type: String, default: null },
            paddleYearlyPriceId: { type: String, default: null },
            stripeMonthlyPriceId: { type: String, default: null },
            stripeYearlyPriceId: { type: String, default: null },
        },
    },
    { timestamps: true }
);

export default mongoose.model("Plan", planSchema);
