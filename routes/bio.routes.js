import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import BioPage from "../models/bioPage.model.js";

const router = express.Router();

// Public Link-in-Bio read & click tracking
router.get("/public/:slug", async (req, res) => {
    try {
        const slug = String(req.params.slug || "").toLowerCase().trim();
        const page = await BioPage.findOneAndUpdate(
            { slug, published: true },
            { $inc: { views: 1 } },
            { new: true }
        ).select("-userId -workspaceOwnerId").lean();
        if (!page) return res.status(404).json({ success: false, message: "Bio page not found." });
        page.links = (page.links || []).filter((l) => l.active !== false).sort((a, b) => (a.order || 0) - (b.order || 0));
        res.json({ success: true, page });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/public/:slug/click/:linkId", async (req, res) => {
    try {
        const slug = String(req.params.slug || "").toLowerCase().trim();
        const page = await BioPage.findOneAndUpdate(
            { slug, published: true, "links._id": req.params.linkId },
            { $inc: { "links.$.clicks": 1 } },
            { new: true }
        );
        if (!page) return res.status(404).json({ success: false, message: "Link not found." });
        const link = page.links.id(req.params.linkId);
        res.json({ success: true, url: link?.url || null, clicks: link?.clicks || 0 });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Workspace-scoped CRUD
router.use(authMiddleware);

router.get("/", authorizePermissions(PERMISSIONS.content.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const pages = await BioPage.find({ workspaceOwnerId: ownerId }).sort({ updatedAt: -1 }).lean();
        res.json({ success: true, pages });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/", authorizePermissions(PERMISSIONS.content.create), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const slug = String(req.body.slug || "").toLowerCase().trim();
        const title = String(req.body.title || "").trim();
        if (!slug || !title) return res.status(400).json({ success: false, message: "slug and title are required." });
        const safeLinks = Array.isArray(req.body.links)
            ? req.body.links
                .filter((l) => l?.title && /^https?:\/\//i.test(String(l.url || "")))
                .map((l, idx) => ({
                    title: String(l.title).trim().slice(0, 120),
                    url: String(l.url).trim(),
                    icon: l.icon || "link",
                    active: l.active !== false,
                    order: Number.isFinite(Number(l.order)) ? Number(l.order) : idx,
                }))
            : [];
        const page = await BioPage.create({
            userId: req.user._id,
            workspaceOwnerId: ownerId,
            slug,
            title,
            bio: String(req.body.bio || "").slice(0, 400),
            avatarUrl: req.body.avatarUrl || null,
            themeColor: req.body.themeColor || "#6366f1",
            backgroundColor: req.body.backgroundColor || "#0f172a",
            published: req.body.published !== false,
            links: safeLinks,
        });
        res.status(201).json({ success: true, page });
    } catch (err) {
        if (err?.code === 11000) return res.status(409).json({ success: false, message: "That slug is already taken." });
        res.status(400).json({ success: false, message: err.message });
    }
});

router.put("/:id", authorizePermissions(PERMISSIONS.content.update), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const updates = {};
        if (typeof req.body.title === "string") updates.title = req.body.title.trim().slice(0, 100);
        if (typeof req.body.bio === "string") updates.bio = req.body.bio.slice(0, 400);
        if (typeof req.body.published === "boolean") updates.published = req.body.published;
        if (typeof req.body.themeColor === "string") updates.themeColor = req.body.themeColor;
        if (typeof req.body.backgroundColor === "string") updates.backgroundColor = req.body.backgroundColor;
        if (Array.isArray(req.body.links)) {
            updates.links = req.body.links
                .filter((l) => l?.title && /^https?:\/\//i.test(String(l.url || "")))
                .map((l, idx) => ({
                    title: String(l.title).trim().slice(0, 120),
                    url: String(l.url).trim(),
                    icon: l.icon || "link",
                    active: l.active !== false,
                    order: Number.isFinite(Number(l.order)) ? Number(l.order) : idx,
                    clicks: Number(l.clicks) || 0,
                }));
        }
        const page = await BioPage.findOneAndUpdate(
            { _id: req.params.id, workspaceOwnerId: ownerId },
            { $set: updates },
            { new: true, runValidators: true }
        );
        if (!page) return res.status(404).json({ success: false, message: "Bio page not found." });
        res.json({ success: true, page });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

router.delete("/:id", authorizePermissions(PERMISSIONS.content.delete), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const deleted = await BioPage.findOneAndDelete({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!deleted) return res.status(404).json({ success: false, message: "Bio page not found." });
        res.json({ success: true, message: "Bio page deleted." });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
