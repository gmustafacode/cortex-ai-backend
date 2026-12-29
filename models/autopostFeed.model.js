import mongoose from "mongoose";

const autopostFeedSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        userId: { type: String, required: true },
        name: { type: String, required: true, trim: true },
        feedUrl: { type: String, required: true, trim: true },
        platforms: [{ type: String }],
        includeUrl: { type: Boolean, default: true },
        generateAiSummary: { type: Boolean, default: false },
        requireApproval: { type: Boolean, default: true },
        isActive: { type: Boolean, default: true, index: true },
        lastSyncedAt: { type: Date, default: null },
        lastItemGuid: { type: String, default: null },
        itemsImported: { type: Number, default: 0 },
        lastError: { type: String, default: null },
    },
    { timestamps: true }
);

export default mongoose.model("AutopostFeed", autopostFeedSchema);
