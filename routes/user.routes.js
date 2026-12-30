import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import { getUserLimits, getUserProfile, updateUserProfile, deleteOwnAccount } from "../controllers/user.controller.js";
import { getUsageSummary } from "../services/quota.service.js";

const router = express.Router();

router.get("/limits", authMiddleware, authorizePermissions(PERMISSIONS.settings.read), getUserLimits);
router.get("/usage", authMiddleware, authorizePermissions(PERMISSIONS.settings.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const usage = await getUsageSummary(ownerId);
        res.json({ success: true, usage });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});
router.get("/profile", authMiddleware, authorizePermissions(PERMISSIONS.business.read), getUserProfile);
router.patch("/profile", authMiddleware, authorizePermissions(PERMISSIONS.settings.update), updateUserProfile);
router.delete("/account", authMiddleware, deleteOwnAccount);

export default router;
