import mongoose from "mongoose";

export const NOTIFICATION_TYPES = [
    "super_admin_message",
    "admin_message",
    "platform_access_update",
    "platform_request_update",
    "external_invitation_update",
    "oauth_event",
    "account_alert",
    "account_disconnected",
    "campaign_review",
    "campaign_rejected",
    "campaign_delivery",
    "budget_threshold",
    "spending_anomaly",
    "ai_recommendation",
    "ai_optimization_report",
    "scheduled_report",
    "webhook_failure",
    "conversion_tracking_issue",
    "billing_event",
    "quota_warning",
    "publish_success",
    "publish_failed",
    "needs_action",
    "approval_required",
    "system",
    "comment",
];

export const NOTIFICATION_CATEGORIES = [
    "communication",
    "platform_access",
    "connections",
    "campaigns",
    "budget",
    "ai_insights",
    "reports",
    "webhooks",
    "conversion_tracking",
    "billing",
    "publishing",
    "system",
];

const TYPE_TO_CATEGORY = {
    super_admin_message: "communication",
    admin_message: "communication",
    platform_access_update: "platform_access",
    platform_request_update: "platform_access",
    external_invitation_update: "platform_access",
    oauth_event: "connections",
    account_alert: "connections",
    account_disconnected: "connections",
    campaign_review: "campaigns",
    campaign_rejected: "campaigns",
    campaign_delivery: "campaigns",
    budget_threshold: "budget",
    spending_anomaly: "budget",
    ai_recommendation: "ai_insights",
    ai_optimization_report: "ai_insights",
    scheduled_report: "reports",
    webhook_failure: "webhooks",
    conversion_tracking_issue: "conversion_tracking",
    billing_event: "billing",
    quota_warning: "billing",
    publish_success: "publishing",
    publish_failed: "publishing",
    needs_action: "publishing",
    approval_required: "publishing",
    comment: "communication",
    system: "system",
};

const notificationSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
        workspaceOwnerId: { type: String, required: true, index: true },
        type: {
            type: String,
            enum: NOTIFICATION_TYPES,
            default: "system",
            index: true,
        },
        category: {
            type: String,
            enum: NOTIFICATION_CATEGORIES,
            default: function () {
                return TYPE_TO_CATEGORY[this.type] || "system";
            },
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
notificationSchema.index({ userId: 1, category: 1, createdAt: -1 });

export { TYPE_TO_CATEGORY };
export default mongoose.model("Notification", notificationSchema);
