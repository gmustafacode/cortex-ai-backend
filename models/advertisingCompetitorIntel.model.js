import mongoose from "mongoose";

const advertisingCompetitorIntelSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        advertiserName: { type: String, required: true, trim: true },
        pageOrDomain: { type: String, default: "" },
        platform: { type: String, enum: ["meta_ad_library", "google_ads_transparency", "linkedin_ad_library", "tiktok_commercial_library", "manual_verified"], default: "manual_verified" },
        country: { type: String, default: "US", uppercase: true },
        adSnapshotUrl: { type: String, default: "" },
        externalArchiveId: { type: String, default: null },
        observedCopy: { type: String, default: "" },
        observedCta: { type: String, default: "" },
        activeStatus: { type: String, default: "active" },
        aiPositioningSummary: { type: String, default: "" },
        source: { type: String, default: "official_ad_library_or_manual" },
        capturedAt: { type: Date, default: Date.now },
    },
    { timestamps: true }
);

advertisingCompetitorIntelSchema.index({ workspaceOwnerId: 1, advertiserName: 1 });

export default mongoose.model("AdvertisingCompetitorIntel", advertisingCompetitorIntelSchema);
