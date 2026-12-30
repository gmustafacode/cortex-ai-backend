import mongoose from "mongoose";

const notificationSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
        workspaceOwnerId: { type: String, required: true, index: true },
        type: {
            type: String,
            enum: [
                "publish_success",
                "publish_failed",
                "needs_action",
                "account_alert",
                "approval_required",
                "quota_warning",
                "system",
                "comment",
                "platform_access_update",
                "admin_message",
            ],
            default: "system",
            index: true,
        },
        title: { type: String, required: true },
        message: { type: String, required: true },
        severity: { type: String, enum: ["info", "success", "warning", "error"], default: "info" },
        read: { type: Boolean, default: false, index: true },
        readAt: { type: Date, default: null },
        link: { type: String, default: null },
        metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
    },
    { timestamps: true }
);

notificationSchema.index({ userId: 1, read: 1, createdAt: -1 });

export default mongoose.model("Notification", notificationSchema);
