import mongoose from "mongoose";

const mediaAssetSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
        workspaceOwnerId: { type: String, required: true, index: true },
        businessId: { type: mongoose.Schema.Types.ObjectId, ref: "Business", default: null },
        publicId: { type: String, required: true, unique: true, index: true },
        url: { type: String, required: true },
        thumbnailUrl: { type: String, default: null },
        resourceType: { type: String, enum: ["image", "video", "raw"], default: "image" },
        mimeType: { type: String, default: null },
        format: { type: String, default: null },
        bytes: { type: Number, default: 0 },
        width: { type: Number, default: null },
        height: { type: Number, default: null },
        duration: { type: Number, default: null },
        title: { type: String, default: "" },
        tags: [{ type: String }],
        folder: { type: String, default: "cortex_ai" },
        isTemporary: { type: Boolean, default: false, index: true },
        expiresAt: { type: Date, default: null },
    },
    { timestamps: true }
);

mediaAssetSchema.index({ workspaceOwnerId: 1, createdAt: -1 });

export default mongoose.model("MediaAsset", mediaAssetSchema);
