import mongoose from "mongoose";

const campaignSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
        workspaceOwnerId: { type: String, required: true, index: true },
        businessId: { type: mongoose.Schema.Types.ObjectId, ref: "Business", default: null },
        name: { type: String, required: true, trim: true },
        objective: { type: String, default: "" },
        description: { type: String, default: "" },
        platforms: [{ type: String, lowercase: true }],
        status: { type: String, enum: ["draft", "active", "paused", "completed"], default: "draft", index: true },
        startDate: { type: Date, default: null },
        endDate: { type: Date, default: null },
        targetPosts: { type: Number, default: 0 },
        budget: { type: Number, default: 0 },
        tags: [{ type: String }],
    },
    { timestamps: true }
);

campaignSchema.index({ workspaceOwnerId: 1, status: 1 });

export default mongoose.model("Campaign", campaignSchema);
