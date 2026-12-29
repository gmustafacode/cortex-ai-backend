import express from "express";
import { createRateLimiter } from "../middleware/security.js";
import { loginBruteForceGuard } from "../middleware/loginGuard.js";
import { superAdminConfig, superAdminLogin } from "../controllers/auth.controller.js";

const router = express.Router();

const superAdminLoginLimiter = createRateLimiter({
    windowMs: 15 * 60_000,
    max: 15,
    keyPrefix: "super_admin_login",
});

router.get("/config", superAdminConfig);
router.post("/login", superAdminLoginLimiter, loginBruteForceGuard, superAdminLogin);

// Explicit fail-closed rejection: public Super Admin signup is prohibited.
router.post("/register", (_req, res) => {
    res.status(403).json({
        success: false,
        code: "REGISTRATION_DISABLED",
        message: "Public Super Admin registration is prohibited.",
    });
});

export default router;
