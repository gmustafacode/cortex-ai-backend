import mongoose from "mongoose";
import { AD_PROVIDERS } from "./advertisingConnection.model.js";

const advertisingAdGroupSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        campaignId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "AdvertisingCampaign",
            required: true,
            index: true,
        },
        advertisingAccountId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "AdvertisingAccount",
            required: true,
        },
        provider: {
            type: String,
            required: true,
            lowercase: true,
            enum: AD_PROVIDERS,
            index: true,
        },
        externalAdGroupId: { type: String, default: null, index: true },

        name: { type: String, required: true, trim: true, maxlength: 200 },
        status: {
            type: String,
            enum: ["draft", "active", "paused", "archived", "error"],
            default: "draft",
        },

        budgetType: { type: String, enum: ["daily", "lifetime", "inherited"], default: "inherited" },
        budgetAmount: { type: Number, default: null },
        currency: { type: String, uppercase: true, default: "USD" },

        bidAmount: { type: Number, default: null },
        optimizationGoal: { type: String, default: null },
        billingEvent: { type: String, default: null },

        targeting: {
            locations: [{ country: String, region: String, city: String, radiusKm: Number }],
            ageMin: { type: Number, default: 18, min: 13, max: 65 },
            ageMax: { type: Number, default: 65, min: 18, max: 100 },
            genders: [{ type: String, enum: ["all", "male", "female"] }],
            languages: [{ type: String }],
            interests: [{ type: String }],
            demographics: [{ type: String }],
            behaviors: [{ type: String }],
            keywords: [{ text: String, matchType: { type: String, enum: ["BROAD", "PHRASE", "EXACT"], default: "BROAD" } }],
            negativeKeywords: [{ type: String }],
            placements: [{ type: String }],
            devices: [{ type: String }],
            customAudienceIds: [{ type: String }],
            lookalikeAudienceIds: [{ type: String }],
            excludedAudienceIds: [{ type: String }],
            audienceExpansion: { type: Boolean, default: false },
            targetingNotes: { type: String, default: "" },
        },

        startDate: { type: Date, default: null },
        endDate: { type: Date, default: null },
        providerRawStatus: { type: String, default: null },
    },
    { timestamps: true }
);

advertisingAdGroupSchema.index({ workspaceOwnerId: 1, campaignId: 1 });

export default mongoose.model("AdvertisingAdGroup", advertisingAdGroupSchema);
