import mongoose from "mongoose";
import { AD_PROVIDERS } from "./advertisingConnection.model.js";

const advertisingConversionSourceSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        advertisingAccountId: { type: mongoose.Schema.Types.ObjectId, ref: "AdvertisingAccount", default: null, index: true },
        provider: { type: String, required: true, lowercase: true, enum: AD_PROVIDERS, index: true },
        trackingType: {
            type: String,
            enum: [
                "meta_pixel",
                "meta_capi",
                "google_conversion_action",
                "tiktok_pixel",
                "tiktok_events_api",
                "linkedin_insight_tag",
                "linkedin_capi",
                "x_pixel",
                "x_capi",
                "pinterest_tag",
                "snap_pixel",
                "uet_tag",
                "reddit_pixel",
                "offline_conversions",
            ],
            required: true,
        },
        name: { type: String, required: true, trim: true, maxlength: 200 },
        externalPixelId: { type: String, required: true, trim: true },
        capiEnabled: { type: Boolean, default: false },
        attributionWindowDays: { type: Number, default: 7, min: 1, max: 90 },
        viewThroughDays: { type: Number, default: 1, min: 0, max: 30 },
        deduplicationKey: { type: String, default: "event_id" },
        status: { type: String, enum: ["configured", "verified", "needs_verification", "error"], default: "configured" },
        lastTestEventAt: { type: Date, default: null },
        lastTestResult: { type: mongoose.Schema.Types.Mixed, default: null },
    },
    { timestamps: true }
);

advertisingConversionSourceSchema.index({ workspaceOwnerId: 1, provider: 1, externalPixelId: 1 });

export default mongoose.model("AdvertisingConversionSource", advertisingConversionSourceSchema);
