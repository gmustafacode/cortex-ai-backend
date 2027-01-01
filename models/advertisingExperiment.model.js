import mongoose from "mongoose";
import { AD_PROVIDERS } from "./advertisingConnection.model.js";

const armSchema = new mongoose.Schema(
    {
        label: { type: String, required: true },
        campaignId: { type: mongoose.Schema.Types.ObjectId, ref: "AdvertisingCampaign", default: null },
        creativeId: { type: mongoose.Schema.Types.ObjectId, ref: "AdvertisingCreative", default: null },
        impressions: { type: Number, default: 0, min: 0 },
        clicks: { type: Number, default: 0, min: 0 },
        conversions: { type: Number, default: 0, min: 0 },
        spend: { type: Number, default: 0, min: 0 },
    },
    { _id: false }
);

const advertisingExperimentSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        provider: { type: String, required: true, lowercase: true, enum: AD_PROVIDERS, index: true },
        name: { type: String, required: true, trim: true, maxlength: 200 },
        hypothesis: { type: String, default: "" },
        variableTested: { type: String, enum: ["creative", "headline", "audience", "bidding", "placement"], default: "creative" },
        primaryMetric: { type: String, enum: ["ctr", "conversion_rate"], default: "ctr" },
        control: { type: armSchema, required: true },
        variant: { type: armSchema, required: true },
        status: { type: String, enum: ["draft", "running", "completed", "stopped"], default: "draft", index: true },
        statisticalResult: {
            significanceStatus: { type: String, default: "insufficient_sample" },
            winnerArm: { type: String, default: null },
            zScore: { type: Number, default: null },
            pValue: { type: Number, default: null },
            confidencePercent: { type: Number, default: null },
        },
        startedAt: { type: Date, default: null },
        endedAt: { type: Date, default: null },
    },
    { timestamps: true }
);

advertisingExperimentSchema.index({ workspaceOwnerId: 1, createdAt: -1 });

export default mongoose.model("AdvertisingExperiment", advertisingExperimentSchema);
