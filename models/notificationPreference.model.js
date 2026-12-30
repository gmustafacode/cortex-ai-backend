import mongoose from "mongoose";
import { NOTIFICATION_CATEGORIES } from "./notification.model.js";

const notificationPreferenceSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true, index: true },
        workspaceOwnerId: { type: String, required: true, index: true },
        inAppEnabled: { type: Boolean, default: true },
        emailEnabled: { type: Boolean, default: true },
        mutedCategories: {
            type: [{ type: String, enum: NOTIFICATION_CATEGORIES }],
            default: [],
        },
        budgetAlertThresholdPercent: { type: Number, default: 85, min: 10, max: 100 },
        digestFrequency: { type: String, enum: ["realtime", "daily", "weekly"], default: "realtime" },
    },
    { timestamps: true }
);

export default mongoose.model("NotificationPreference", notificationPreferenceSchema);
