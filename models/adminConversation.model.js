import mongoose from "mongoose";

export const CONVERSATION_TOPICS = [
    "platform_approval",
    "tester_invitation",
    "api_permissions",
    "business_verification",
    "oauth_issue",
    "ad_account_access",
    "campaign_error",
    "billing_issue",
    "other",
];

export const CONVERSATION_STATUSES = [
    "open",
    "awaiting_admin",
    "awaiting_user",
    "resolved",
    "closed",
];

const adminConversationSchema = new mongoose.Schema(
    {
        conversationCode: { type: String, required: true, unique: true, index: true },
        workspaceOwnerId: { type: String, required: true, index: true },
        workspaceName: { type: String, default: null },
        createdByUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
        createdByEmail: { type: String, required: true },

        subject: { type: String, required: true, trim: true, maxlength: 200 },
        topic: { type: String, enum: CONVERSATION_TOPICS, default: "other", index: true },
        platform: { type: String, lowercase: true, trim: true, default: null },

        platformAccessRequestId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "PlatformAccessRequest",
            default: null,
            index: true,
        },
        platformAccessRequestCode: { type: String, default: null },

        status: { type: String, enum: CONVERSATION_STATUSES, default: "open", index: true },
        priority: { type: String, enum: ["low", "normal", "high", "urgent"], default: "normal" },

        assignedAdminId: { type: String, default: null, index: true },
        assignedAdminEmail: { type: String, default: null },

        unreadByUserCount: { type: Number, default: 0 },
        unreadByAdminCount: { type: Number, default: 1 },
        lastReadByUserAt: { type: Date, default: null },
        lastReadByAdminAt: { type: Date, default: null },
        lastMessageAt: { type: Date, default: Date.now, index: true },
        lastPublicMessagePreview: { type: String, default: "" },
    },
    { timestamps: true }
);

adminConversationSchema.index({ workspaceOwnerId: 1, lastMessageAt: -1 });

export default mongoose.model("AdminConversation", adminConversationSchema);
