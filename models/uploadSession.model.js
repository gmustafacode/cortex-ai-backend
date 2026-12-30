import mongoose from "mongoose";

const uploadSessionSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
        workspaceOwnerId: { type: String, required: true, index: true },
        platform: {
            type: String,
            enum: ["cloudinary", "youtube", "tiktok", "facebook", "instagram", "linkedin"],
            default: "cloudinary",
            index: true,
        },
        provider: {
            type: String,
            enum: ["cloudinary", "youtube", "tiktok"],
            default: "cloudinary",
        },
        fileName: { type: String, required: true },
        mimeType: { type: String, default: "application/octet-stream" },
        totalBytes: { type: Number, required: true, min: 1 },
        uploadedBytes: { type: Number, default: 0, min: 0 },
        chunkSize: { type: Number, default: 2 * 1024 * 1024 },
        fingerprint: { type: String, required: true, index: true },
        status: {
            type: String,
            enum: ["initiated", "uploading", "completed", "failed", "aborted", "expired"],
            default: "initiated",
            index: true,
        },
        providerSessionUri: { type: String, default: null },
        externalId: { type: String, default: null },
        assetUrl: { type: String, default: null },
        tempAssetPublicId: { type: String, default: null },
        tempAssetResourceType: { type: String, default: "video" },
        metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
        retryCount: { type: Number, default: 0 },
        lastError: { type: String, default: null },
        expiresAt: {
            type: Date,
            default: () => new Date(Date.now() + 24 * 60 * 60 * 1000),
            index: true,
        },
    },
    { timestamps: true }
);

uploadSessionSchema.index({ workspaceOwnerId: 1, platform: 1, fingerprint: 1, status: 1 });

export default mongoose.model("UploadSession", uploadSessionSchema);
