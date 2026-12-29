import express from "express";
import {
    register,
    login,
    logout,
    forgotPassword,
    resetPassword,
    verifyEmail,
    listSessions,
} from "../controllers/auth.controller.js";
import authMiddleware from "../middleware/auth.js";
import { loginBruteForceGuard } from "../middleware/loginGuard.js";

const router = express.Router();

router.post("/register", register);
router.post("/login", loginBruteForceGuard, login);
router.post("/logout", authMiddleware, logout);
router.post("/forgot-password", forgotPassword);
router.post("/reset-password", resetPassword);
router.get("/verify-email", verifyEmail);
router.post("/verify-email", verifyEmail);
router.get("/sessions", authMiddleware, listSessions);

export default router;
