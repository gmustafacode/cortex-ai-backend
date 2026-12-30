import ScheduledPost from "../models/scheduledPost.model.js";
import Post from "../models/post.model.js";
import LinkedInPost from "../models/linkedinPost.model.js";
import { resolveWorkspaceOwnerId } from "../lib/rbac.js";

// GET /api/calendar
export const getCalendarEvents = async (req, res) => {
    try {
        const userId = req.userId;
        const ownerId = req.user ? resolveWorkspaceOwnerId(req.user) : String(userId);
        const filter = req.user ? { $or: [{ workspaceOwnerId: ownerId }, { userId }] } : { userId };

        const [scheduledPosts, regularPosts, linkedInPosts] = await Promise.all([
            ScheduledPost.find(filter).lean(),
            Post.find({ userId }).lean(),
            LinkedInPost.find({ userId }).lean(),
        ]);

        const events = [];

        scheduledPosts.forEach((p) => {
            const date = p.scheduledAt || p.publishedAt || p.createdAt;
            if (date) {
                const text = p.contentText || p.content || "";
                events.push({
                    id: `scheduled-${p._id}`,
                    _id: p._id.toString(),
                    title: p.title || (text.length > 60 ? text.slice(0, 60) + "…" : text),
                    contentText: text,
                    date: new Date(date).toISOString(),
                    timezone: p.timezone || "UTC",
                    platform: p.platform || "general",
                    platforms: p.platforms?.length ? p.platforms : (p.platform ? [p.platform] : []),
                    postType: p.postType || "TEXT",
                    isShort: Boolean(p.isShort),
                    mediaUrl: p.mediaUrl || p.mediaUrls?.[0] || null,
                    status: p.status || "scheduled",
                    approvalStatus: p.approvalStatus || "approved",
                    tags: p.tags || [],
                    type: "scheduled",
                });
            }
        });

        regularPosts.forEach((p) => {
            const date = p.scheduledAt || p.createdAt;
            if (date) {
                const text = p.contentText || p.content || "";
                events.push({
                    id: `post-${p._id}`,
                    _id: p._id.toString(),
                    title: p.title || (text.length > 60 ? text.slice(0, 60) + "…" : text),
                    contentText: text,
                    date: new Date(date).toISOString(),
                    timezone: p.timezone || "UTC",
                    platform: p.platform || p.platforms?.[0] || "general",
                    platforms: p.platforms?.length ? p.platforms : (p.platform ? [p.platform] : []),
                    postType: p.postType || "TEXT",
                    isShort: Boolean(p.isShort),
                    mediaUrl: p.mediaUrls?.[0] || null,
                    status: p.status || "draft",
                    type: "standard",
                });
            }
        });

        linkedInPosts.forEach((p) => {
            const date = p.scheduledAt || p.createdAt;
            if (date) {
                const text = p.description || p.contentText || "";
                events.push({
                    id: `li-${p._id}`,
                    _id: p._id.toString(),
                    title: text.length > 60 ? text.slice(0, 60) + "…" : text,
                    contentText: text,
                    date: new Date(date).toISOString(),
                    platform: "linkedin",
                    platforms: ["linkedin"],
                    status: p.status ? p.status.toLowerCase() : "published",
                    type: "linkedin",
                });
            }
        });

        res.status(200).json({ success: true, events });
    } catch (error) {
        console.error("[Calendar Error]:", error);
        res.status(500).json({ success: false, message: "Failed to fetch calendar events", error: error.message });
    }
};
