import mongoose from "mongoose";

const competitorSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
        workspaceOwnerId: { type: String, required: true, index: true },
        name: { type: String, required: true, trim: true, maxlength: 120 },
        platform: {
            type: String,
            required: true,
            lowercase: true,
            enum: ["facebook", "instagram", "linkedin", "x", "tiktok", "youtube", "threads"],
        },
        handle: { type: String, required: true, trim: true, maxlength: 120 },
        profileUrl: { type: String, default: null },
        notes: { type: String, default: "", maxlength: 1000 },
        // Manually recorded or API-synced snapshots (never fabricated)
        snapshots: [
            {
                recordedAt: { type: Date, default: Date.now },
                followers: { type: Number, default: null },
                avgEngagementRate: { type: Number, default: null },
                postsPerWeek: { type: Number, default: null },
                source: { type: String, enum: ["manual", "api"], default: "manual" },
            },
        ],
    },
    { timestamps: true }
);

competitorSchema.index({ workspaceOwnerId: 1, platform: 1, handle: 1 }, { unique: true });

export default mongoose.model("Competitor", competitorSchema);
