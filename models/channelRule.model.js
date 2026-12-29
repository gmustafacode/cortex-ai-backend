import mongoose from "mongoose";

const channelRuleSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        createdBy: { type: String, required: true },
        name: { type: String, required: true, trim: true, maxlength: 120 },
        platform: { type: String, default: "all", lowercase: true, trim: true },
        socialAccountId: { type: mongoose.Schema.Types.ObjectId, ref: "SocialAccount", default: null },
        enabled: { type: Boolean, default: true },
        requireApproval: { type: Boolean, default: false },
        defaultHashtags: [{ type: String, trim: true }],
        captionPrefix: { type: String, default: "", maxlength: 500 },
        captionSuffix: { type: String, default: "", maxlength: 500 },
        autoShortenLinks: { type: Boolean, default: false },
        timezone: { type: String, default: "UTC" },
        quietHoursStart: { type: String, default: "" },
        quietHoursEnd: { type: String, default: "" },
        allowedDays: {
            type: [String],
            default: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
        },
        maxPostsPerDay: { type: Number, default: null },
        retryPolicy: {
            maxRetries: { type: Number, default: 3, min: 0, max: 10 },
            backoffMinutes: { type: Number, default: 5, min: 1, max: 120 },
        },
        notes: { type: String, default: "", maxlength: 500 },
    },
    { timestamps: true }
);

channelRuleSchema.index({ workspaceOwnerId: 1, platform: 1, enabled: 1 });

export default mongoose.model("ChannelRule", channelRuleSchema);
