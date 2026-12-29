import express from "express";
import axios from "axios";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import AutopostFeed from "../models/autopostFeed.model.js";
import ScheduledPost from "../models/scheduledPost.model.js";

const router = express.Router();
router.use(authMiddleware);

function extractRssItems(xml = "") {
    const items = [];
    const itemRegex = /<(?:item|entry)\b[^>]*>([\s\S]*?)<\/(?:item|entry)>/gi;
    let match;
    while ((match = itemRegex.exec(xml)) !== null && items.length < 10) {
        const block = match[1];
        const getTag = (tag) => {
            const m = block.match(new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${tag}>`, "i"));
            return m ? m[1].trim() : "";
        };
        const title = getTag("title");
        const link = getTag("link") || (block.match(/<link[^>]+href=["']([^"']+)["']/i)?.[1] || "");
        const guid = getTag("guid") || getTag("id") || link || title;
        const desc = getTag("description") || getTag("summary") || "";
        if (title || link) items.push({ title, link, guid, desc: desc.replace(/<[^>]+>/g, "").slice(0, 300) });
    }
    return items;
}

router.get("/", authorizePermissions(PERMISSIONS.automation.read), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const feeds = await AutopostFeed.find({ workspaceOwnerId: ownerId }).sort({ createdAt: -1 }).lean();
    res.json({ success: true, feeds });
});

router.post("/", authorizePermissions(PERMISSIONS.automation.create), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const { name, feedUrl, platforms, includeUrl, generateAiSummary } = req.body || {};
    if (!name?.trim() || !feedUrl?.trim()) {
        return res.status(400).json({ success: false, message: "Feed name and RSS/Atom URL are required." });
    }
    if (!/^https?:\/\//i.test(feedUrl.trim())) {
        return res.status(400).json({ success: false, message: "feedUrl must start with http:// or https://." });
    }
    const feed = await AutopostFeed.create({
        workspaceOwnerId: ownerId,
        userId: String(req.user._id),
        name: name.trim(),
        feedUrl: feedUrl.trim(),
        platforms: Array.isArray(platforms) && platforms.length > 0 ? platforms : ["linkedin"],
        includeUrl: includeUrl !== false,
        generateAiSummary: Boolean(generateAiSummary),
        requireApproval: true,
        isActive: true,
    });
    res.status(201).json({ success: true, feed });
});

router.post("/:id/sync", authorizePermissions(PERMISSIONS.automation.update), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const feed = await AutopostFeed.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
    if (!feed) return res.status(404).json({ success: false, message: "Autopost feed not found." });

    try {
        const resp = await axios.get(feed.feedUrl, { timeout: 15000, responseType: "text" });
        const items = extractRssItems(String(resp.data || ""));
        let createdCount = 0;

        for (const item of items.slice(0, 3)) {
            if (feed.lastItemGuid && item.guid === feed.lastItemGuid) break;
            const text = [item.title, item.desc, feed.includeUrl && item.link ? item.link : ""].filter(Boolean).join("\n\n");
            for (const platform of feed.platforms) {
                await ScheduledPost.create({
                    userId: String(req.user._id),
                    platform,
                    contentText: text,
                    status: "awaiting_approval", // Mandatory human approval before publishing
                    approvalStatus: "pending",
                    scheduledAt: new Date(Date.now() + 3600_000),
                    source: "autopost_rss",
                });
            }
            createdCount += 1;
        }

        feed.lastSyncedAt = new Date();
        if (items[0]?.guid) feed.lastItemGuid = items[0].guid;
        feed.itemsImported += createdCount;
        feed.lastError = null;
        await feed.save();

        res.json({ success: true, createdCount, feed });
    } catch (err) {
        feed.lastError = err.message;
        await feed.save();
        res.status(502).json({ success: false, message: `Failed to fetch RSS feed: ${err.message}` });
    }
});

router.post("/:id/active", authorizePermissions(PERMISSIONS.automation.update), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const feed = await AutopostFeed.findOneAndUpdate(
        { _id: req.params.id, workspaceOwnerId: ownerId },
        { $set: { isActive: Boolean(req.body?.active) } },
        { new: true }
    );
    if (!feed) return res.status(404).json({ success: false, message: "Feed not found." });
    res.json({ success: true, feed });
});

router.delete("/:id", authorizePermissions(PERMISSIONS.automation.delete), async (req, res) => {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const del = await AutopostFeed.deleteOne({ _id: req.params.id, workspaceOwnerId: ownerId });
    if (!del.deletedCount) return res.status(404).json({ success: false, message: "Feed not found." });
    res.json({ success: true });
});

export default router;
