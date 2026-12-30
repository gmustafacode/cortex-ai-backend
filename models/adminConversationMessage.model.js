import mongoose from "mongoose";

const attachmentSubSchema = new mongoose.Schema(
    {
        title: { type: String, required: true, trim: true, maxlength: 160 },
        url: { type: String, required: true },
        publicId: { type: String, default: null },
        mimeType: { type: String, default: null },
        bytes: { type: Number, default: 0 },
    },
    { _id: true }
);

const adminConversationMessageSchema = new mongoose.Schema(
    {
        conversationId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "AdminConversation",
            required: true,
            index: true,
        },
        workspaceOwnerId: { type: String, required: true, index: true },
        senderId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
        senderRole: { type: String, enum: ["SUPER_ADMIN", "ADMIN"], required: true },
        senderName: { type: String, required: true },
        senderEmail: { type: String, required: true },

        // CRITICAL SECURITY: "internal_note" is strictly reserved for SUPER_ADMIN and never exposed to normal users
        visibility: {
            type: String,
            enum: ["public", "internal_note"],
            default: "public",
            index: true,
        },

        body: { type: String, required: true, maxlength: 4000 },
        attachments: [attachmentSubSchema],
    },
    { timestamps: true }
);

adminConversationMessageSchema.index({ conversationId: 1, createdAt: 1 });

export default mongoose.model("AdminConversationMessage", adminConversationMessageSchema);
