import Notification, { TYPE_TO_CATEGORY } from "../models/notification.model.js";
import NotificationPreference from "../models/notificationPreference.model.js";

export async function createNotification({
    userId,
    workspaceOwnerId,
    type = "system",
    category = null,
    title,
    message,
    severity = "info",
    link = null,
    metadata = {},
    force = false,
}) {
    try {
        if (!userId) return null;
        const resolvedCategory = category || TYPE_TO_CATEGORY[type] || "system";

        if (!force) {
            const pref = await NotificationPreference.findOne({ userId }).lean().catch(() => null);
            if (pref) {
                if (pref.inAppEnabled === false) return null;
                if (Array.isArray(pref.mutedCategories) && pref.mutedCategories.includes(resolvedCategory)) {
                    return null;
                }
            }
        }

        return await Notification.create({
            userId,
            workspaceOwnerId: String(workspaceOwnerId || userId),
            type,
            category: resolvedCategory,
            title,
            message,
            severity,
            link,
            metadata,
        });
    } catch (error) {
        console.warn("[Notification] Failed to create notification:", error.message);
        return null;
    }
}
