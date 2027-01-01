import mongoose from "mongoose";
import { AD_PROVIDERS } from "./advertisingConnection.model.js";

const advertisingMetricSnapshotSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        advertisingAccountId: { type: mongoose.Schema.Types.ObjectId, ref: "AdvertisingAccount", required: true, index: true },
        campaignId: { type: mongoose.Schema.Types.ObjectId, ref: "AdvertisingCampaign", default: null, index: true },
        provider: { type: String, required: true, lowercase: true, enum: AD_PROVIDERS, index: true },
        externalCampaignId: { type: String, default: null },
        campaignName: { type: String, default: null },
        dateBucket: { type: String, required: true, index: true }, // YYYY-MM-DD or range key
        currency: { type: String, required: true, uppercase: true, default: "USD" },
        spend: { type: Number, default: 0 },
        impressions: { type: Number, default: 0 },
        clicks: { type: Number, default: 0 },
        conversions: { type: Number, default: 0 },
        leads: { type: Number, default: 0 },
        revenue: { type: Number, default: 0 },
        ctr: { type: Number, default: 0 },
        cpc: { type: Number, default: 0 },
        cpm: { type: Number, default: 0 },
        cpa: { type: Number, default: null },
        roas: { type: Number, default: null },
        source: { type: String, default: "provider_api" },
        syncedAt: { type: Date, default: Date.now },
    },
    { timestamps: true }
);

advertisingMetricSnapshotSchema.index({ workspaceOwnerId: 1, provider: 1, dateBucket: -1 });

export default mongoose.model("AdvertisingMetricSnapshot", advertisingMetricSnapshotSchema);
