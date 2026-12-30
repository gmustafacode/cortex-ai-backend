import mongoose from "mongoose";
import { AD_PROVIDERS } from "./advertisingConnection.model.js";

export const AD_CAMPAIGN_STATUSES = [
    "draft",
    "awaiting_approval",
    "approved",
    "scheduled",
    "in_review",
    "active",
    "paused",
    "rejected",
    "completed",
    "archived",
    "error",
];

const advertisingCampaignSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        createdByUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
        createdByEmail: { type: String, default: null },
        advertisingAccountId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "AdvertisingAccount",
            required: true,
            index: true,
        },
        provider: {
            type: String,
            required: true,
            lowercase: true,
            enum: AD_PROVIDERS,
            index: true,
        },
        externalAccountId: { type: String, required: true },
        externalCampaignId: { type: String, default: null, index: true },

        name: { type: String, required: true, trim: true, maxlength: 200 },
        campaignType: { type: String, default: null }, // e.g., SEARCH, DISPLAY, DEMAND_GEN, PERFORMANCE_MAX, AUCTION
        objective: { type: String, required: true },
        buyingType: { type: String, default: "AUCTION" },
        specialAdCategories: [{ type: String }], // e.g., CREDIT, EMPLOYMENT, HOUSING, SOCIAL_ISSUES

        status: {
            type: String,
            enum: AD_CAMPAIGN_STATUSES,
            default: "draft",
            index: true,
        },
        approvalStatus: {
            type: String,
            enum: ["not_required", "pending", "approved", "rejected"],
            default: "not_required",
        },
        approvedByUserId: { type: String, default: null },
        approvedAt: { type: Date, default: null },
        approvalNote: { type: String, default: null },

        budgetScope: { type: String, enum: ["campaign", "ad_group"], default: "campaign" },
        budgetType: { type: String, enum: ["daily", "lifetime", "campaign_total"], default: "daily" },
        budgetAmount: { type: Number, required: true, min: 0 },
        currency: { type: String, required: true, uppercase: true, default: "USD" },
        timezone: { type: String, default: "UTC" },

        bidStrategy: { type: String, default: "LOWEST_COST" },
        bidCap: { type: Number, default: null },
        costCap: { type: Number, default: null },
        targetCpa: { type: Number, default: null },
        targetRoas: { type: Number, default: null },
        optimizationGoal: { type: String, default: null },
        attributionSetting: { type: String, default: null },

        startDate: { type: Date, default: null },
        endDate: { type: Date, default: null },

        tracking: {
            pixelId: { type: String, default: null },
            conversionActionId: { type: String, default: null },
            capiEnabled: { type: Boolean, default: false },
            utmParameters: { type: String, default: "" },
            trackingWarning: { type: String, default: null },
        },

        spendConfirmation: {
            confirmed: { type: Boolean, default: false },
            confirmedByUserId: { type: String, default: null },
            confirmedByEmail: { type: String, default: null },
            confirmedAt: { type: Date, default: null },
            confirmedBudgetAmount: { type: Number, default: null },
            confirmedCurrency: { type: String, default: null },
        },

        // Provider execution & live status (never fabricated locally)
        providerSyncStatus: {
            type: String,
            enum: ["draft_local", "queued_for_launch", "synced", "launch_failed", "not_configured"],
            default: "draft_local",
        },
        providerRawStatus: { type: String, default: null },
        lastProviderResponse: { type: mongoose.Schema.Types.Mixed, default: null },
        lastProviderError: { type: String, default: null },
        launchedAt: { type: Date, default: null },

        // Populated only by real provider insights ingestion
        metricsSnapshot: {
            spend: { type: Number, default: null },
            impressions: { type: Number, default: null },
            clicks: { type: Number, default: null },
            conversions: { type: Number, default: null },
            revenue: { type: Number, default: null },
            source: { type: String, default: null },
            syncedAt: { type: Date, default: null },
        },

        providerSpecificConfig: { type: mongoose.Schema.Types.Mixed, default: {} },
    },
    { timestamps: true }
);

advertisingCampaignSchema.index({ workspaceOwnerId: 1, provider: 1, status: 1 });
advertisingCampaignSchema.index({ workspaceOwnerId: 1, createdAt: -1 });

export default mongoose.model("AdvertisingCampaign", advertisingCampaignSchema);
