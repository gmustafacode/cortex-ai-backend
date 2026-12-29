import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import MediaAsset from "../models/mediaAsset.model.js";
import { deleteTemporaryMedia } from "../services/cloudinary.service.js";

const router = express.Router();
router.use(authMiddleware);

router.get("/", authorizePermissions(PERMISSIONS.content.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const { resourceType, tag, page = 1, limit = 30 } = req.query;
        const filter = { workspaceOwnerId: ownerId, isTemporary: false };
        if (resourceType) filter.resourceType = String(resourceType);
        if (tag) filter.tags = String(tag);

        const skip = (Math.max(1, Number(page)) - 1) * Math.min(100, Number(limit));
        const [assets, total] = await Promise.all([
            MediaAsset.find(filter).sort({ createdAt: -1 }).skip(skip).limit(Math.min(100, Number(limit))).lean(),
            MediaAsset.countDocuments(filter),
        ]);
        res.json({ success: true, assets, pagination: { page: Number(page), limit: Number(limit), total } });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/", authorizePermissions(PERMISSIONS.content.create), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const { publicId, url, resourceType = "image", title = "", tags = [], businessId = null, bytes = 0, format = null } = req.body;
        if (!publicId || !url) return res.status(400).json({ success: false, message: "publicId and url are required." });

        const asset = await MediaAsset.findOneAndUpdate(
            { publicId, workspaceOwnerId: ownerId },
            {
                $set: {
                    userId: req.user._id,
                    workspaceOwnerId: ownerId,
                    businessId,
                    publicId,
                    url,
                    resourceType,
                    title,
                    tags,
                    bytes,
                    format,
                    isTemporary: false,
                },
            },
            { upsert: true, new: true }
        );
        res.status(201).json({ success: true, asset });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.delete("/:id", authorizePermissions(PERMISSIONS.content.delete), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const asset = await MediaAsset.findOneAndDelete({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!asset) return res.status(404).json({ success: false, message: "Media asset not found." });
        await deleteTemporaryMedia(asset.publicId, asset.resourceType || "image").catch(() => {});
        res.json({ success: true, message: "Asset deleted." });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
