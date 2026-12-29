import mongoose from "mongoose";

const plugSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        userId: { type: String, required: true },
        socialAccountId: { type: mongoose.Schema.Types.ObjectId, ref: "SocialAccount", default: null },
        platform: { type: String, required: true, lowercase: true, trim: true, index: true },
        name: { type: String, required: true, trim: true },
        plugType: {
            type: String,
            enum: ["auto_reply", "auto_repost", "auto_dm", "add_first_comment", "engagement_boost"],
            default: "auto_reply",
        },
        triggerMetric: { type: String, enum: ["likes", "comments", "reposts", "views", "immediate"], default: "likes" },
        threshold: { type: Number, default: 10, min: 0 },
        actionContent: { type: String, default: "" },
        keywords: [{ type: String }],
        delayMinutes: { type: Number, default: 0, min: 0 },
        isActive: { type: Boolean, default: true, index: true },
        executionsCount: { type: Number, default: 0 },
        lastTriggeredAt: { type: Date, default: null },
    },
    { timestamps: true }
);

export default mongoose.model("Plug", plugSchema);
