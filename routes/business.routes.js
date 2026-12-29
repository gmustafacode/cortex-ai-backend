import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId, isPlatformRole } from "../lib/rbac.js";
import Business from "../models/business.model.js";
import { logAudit } from "../services/audit.service.js";

const router = express.Router();
router.use(authMiddleware);

router.get("/", authorizePermissions(PERMISSIONS.business.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const businesses = await Business.find({ workspaceOwnerId: ownerId }).sort({ isDefault: -1, createdAt: -1 }).lean();
        res.json({ success: true, businesses });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/", authorizePermissions(PERMISSIONS.business.create), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        if (!req.body.name?.trim()) return res.status(400).json({ success: false, message: "Business name is required." });
        const business = await Business.create({
            ...req.body,
            userId: req.user._id,
            workspaceOwnerId: ownerId,
            name: req.body.name.trim(),
        });
        await logAudit({ req, action: "business.create", resourceType: "business", resourceId: business._id });
        res.status(201).json({ success: true, business });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.put("/:id", authorizePermissions(PERMISSIONS.business.update), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const filter = isPlatformRole(req.user.role) ? { _id: req.params.id } : { _id: req.params.id, workspaceOwnerId: ownerId };
        const { userId, workspaceOwnerId, ...updates } = req.body;
        const business = await Business.findOneAndUpdate(filter, { $set: updates }, { new: true, runValidators: true });
        if (!business) return res.status(404).json({ success: false, message: "Business not found." });
        await logAudit({ req, action: "business.update", resourceType: "business", resourceId: business._id });
        res.json({ success: true, business });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/:id/products", authorizePermissions(PERMISSIONS.business.update), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        if (!req.body.name?.trim()) return res.status(400).json({ success: false, message: "Product name is required." });
        const business = await Business.findOneAndUpdate(
            { _id: req.params.id, workspaceOwnerId: ownerId },
            { $push: { products: req.body } },
            { new: true }
        );
        if (!business) return res.status(404).json({ success: false, message: "Business not found." });
        res.status(201).json({ success: true, business });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.delete("/:id/products/:productId", authorizePermissions(PERMISSIONS.business.update), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const business = await Business.findOneAndUpdate(
            { _id: req.params.id, workspaceOwnerId: ownerId },
            { $pull: { products: { _id: req.params.productId } } },
            { new: true }
        );
        if (!business) return res.status(404).json({ success: false, message: "Business not found." });
        res.json({ success: true, business });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.delete("/:id", authorizePermissions(PERMISSIONS.business.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const filter = isPlatformRole(req.user.role) ? { _id: req.params.id } : { _id: req.params.id, workspaceOwnerId: ownerId };
        const deleted = await Business.findOneAndDelete(filter);
        if (!deleted) return res.status(404).json({ success: false, message: "Business not found." });
        await logAudit({ req, action: "business.delete", resourceType: "business", resourceId: deleted._id });
        res.json({ success: true, message: "Business deleted." });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
