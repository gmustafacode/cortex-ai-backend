import mongoose from "mongoose";

const derivativeSchema = new mongoose.Schema(
    {
        platform: { type: String, required: true },
        variant: { type: String, default: "original" },
        url: { type: String, required: true },
        mimeType: { type: String, default: null },
        bytes: { type: Number, default: null },
        width: { type: Number, default: null },
        height: { type: Number, default: null },
        status: { type: String, enum: ["ready", "processing", "failed"], default: "ready" },
        error: { type: String, default: null },
    },
    { _id: false }
);

const destinationRefSchema = new mongoose.Schema(
    {
        platform: { type: String, required: true },
        externalMediaId: { type: String, default: null },
        uploadSessionId: { type: String, default: null },
        status: { type: String, enum: ["reused", "uploaded", "processing", "failed"], default: "reused" },
        uploadedAt: { type: Date, default: null },
    },
    { _id: false }
);

const mediaAssetSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
        fingerprint: { type: String, required: true, index: true },
        fileName: { type: String, required: true },
        mimeType: { type: String, default: "application/octet-stream" },
        kind: { type: String, enum: ["image", "video", "document"], required: true },
        bytes: { type: Number, default: null },
        width: { type: Number, default: null },
        height: { type: Number, default: null },
        durationSec: { type: Number, default: null },
        aspectRatio: { type: String, default: null },
        masterUrl: { type: String, required: true },
        cloudinaryPublicId: { type: String, default: null },
        status: { type: String, enum: ["ready", "processing", "failed"], default: "ready" },
        derivatives: [derivativeSchema],
        destinationRefs: [destinationRefSchema],
    },
    { timestamps: true }
);

mediaAssetSchema.index({ workspaceOwnerId: 1, fingerprint: 1 }, { unique: true });

export default mongoose.model("MediaAsset", mediaAssetSchema);
