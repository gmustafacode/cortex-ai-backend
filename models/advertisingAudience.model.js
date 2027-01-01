import mongoose from "mongoose";
import { AD_PROVIDERS } from "./advertisingConnection.model.js";

const advertisingAudienceSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        advertisingAccountId: { type: mongoose.Schema.Types.ObjectId, ref: "AdvertisingAccount", default: null, index: true },
        provider: { type: String, required: true, lowercase: true, enum: AD_PROVIDERS, index: true },
        externalAudienceId: { type: String, default: null, index: true },
        name: { type: String, required: true, trim: true, maxlength: 200 },
        audienceType: {
            type: String,
            enum: ["saved", "custom", "lookalike", "retargeting", "matched", "tailored", "customer_match"],
            default: "custom",
        },
        source: { type: String, enum: ["local_builder", "provider_sync", "pixel_rule", "customer_list"], default: "local_builder" },
        estimatedSize: { type: Number, default: null },
        retentionDays: { type: Number, default: 180, min: 1, max: 540 },
        ruleSummary: { type: String, default: "" },
        targetingSpec: { type: mongoose.Schema.Types.Mixed, default: {} },
        excludedAudienceIds: [{ type: String }],
        status: { type: String, enum: ["ready", "populating", "synced", "error"], default: "ready" },
        lastSyncedAt: { type: Date, default: null },
    },
    { timestamps: true }
);

advertisingAudienceSchema.index({ workspaceOwnerId: 1, provider: 1, createdAt: -1 });

export default mongoose.model("AdvertisingAudience", advertisingAudienceSchema);
