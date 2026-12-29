import Notification from "../models/notification.model.js";

export async function createNotification({ userId, workspaceOwnerId, type = "system", title, message, severity = "info", link = null, metadata = {} }) {
    try {
        if (!userId) return null;
        return await Notification.create({
            userId,
            workspaceOwnerId: String(workspaceOwnerId || userId),
            type,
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
