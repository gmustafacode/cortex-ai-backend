import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS } from "../lib/rbac.js";
import { getConnectedAccounts, disconnectAccount } from "../controllers/social.controller.js";
import { getAllPlatformCapabilities } from "../integrations/registry.js";
import PlatformConfiguration from "../models/platformConfiguration.model.js";

const router = express.Router();

router.get("/capabilities", authMiddleware, async (_req, res) => {
    const configs = await PlatformConfiguration.find({}).lean().catch(() => []);
    const statusMap = new Map(configs.map((c) => [c.platform, c]));
    const platforms = getAllPlatformCapabilities().map((p) => ({
        ...p,
        operationalStatus: statusMap.get(p.platform)?.status || "ACTIVE",
        maintenanceMessage: statusMap.get(p.platform)?.maintenanceMessage || null,
    }));
    res.json({ success: true, platforms });
});

router.get("/accounts", authMiddleware, authorizePermissions(PERMISSIONS.socialAccounts.read), getConnectedAccounts);
router.delete("/accounts/:id", authMiddleware, authorizePermissions(PERMISSIONS.socialAccounts.disconnect), disconnectAccount);

export default router;
