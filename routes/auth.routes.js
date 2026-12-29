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

const router = express.Router();

router.post("/register", register);
router.post("/login", login);
router.post("/logout", authMiddleware, logout);
router.post("/forgot-password", forgotPassword);
router.post("/reset-password", resetPassword);
router.get("/verify-email", verifyEmail);
router.post("/verify-email", verifyEmail);
router.get("/sessions", authMiddleware, listSessions);

export default router;
