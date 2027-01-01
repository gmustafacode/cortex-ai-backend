import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizeRoles } from "../middleware/rbac.js";
import { ROLES } from "../lib/rbac.js";
import {
    getPlatforms,
    getPlatform,
    updatePlatformStatus,
    updatePlatformCredentials,
    testPlatformDiagnostics,
} from "../controllers/platform.controller.js";

const router = express.Router();

// Read-only platform status available to any authenticated user (so UI can show maintenance banners)
router.get("/public/status", authMiddleware, getPlatforms);

// All platform management mutations strictly require SUPER_ADMIN (fails closed)
router.use(authMiddleware, authorizeRoles(ROLES.SUPER_ADMIN));

router.get("/", getPlatforms);
router.get("/:platform", getPlatform);
router.patch("/:platform/status", updatePlatformStatus);
router.put("/:platform/credentials", updatePlatformCredentials);
router.post("/:platform/test", testPlatformDiagnostics);

export default router;
