import mongoose from "mongoose";
import { AD_PROVIDERS } from "./advertisingConnection.model.js";

const advertisingCreativeSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        createdByUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
        name: { type: String, required: true, trim: true, maxlength: 200 },
        provider: { type: String, required: true, lowercase: true, enum: AD_PROVIDERS, index: true },
        format: { type: String, required: true },
        primaryText: { type: String, default: "", maxlength: 3000 },
        headline: { type: String, default: "", maxlength: 300 },
        headlines: [{ type: String, maxlength: 150 }],
        description: { type: String, default: "", maxlength: 1000 },
        descriptions: [{ type: String, maxlength: 300 }],
        callToAction: { type: String, default: "LEARN_MORE" },
        destinationUrl: { type: String, default: "" },
        mediaAssetIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "MediaAsset" }],
        mediaUrls: [{ url: String, resourceType: { type: String, default: "image" }, width: Number, height: Number, duration: Number }],
        tags: [{ type: String }],
        aiGenerated: { type: Boolean, default: false },
        aiProviderUsed: { type: String, default: null },
        validationStatus: { type: String, enum: ["valid", "warnings", "invalid"], default: "valid" },
        validationIssues: [{ type: String }],
        version: { type: Number, default: 1 },
    },
    { timestamps: true }
);

advertisingCreativeSchema.index({ workspaceOwnerId: 1, provider: 1, updatedAt: -1 });

export default mongoose.model("AdvertisingCreative", advertisingCreativeSchema);
