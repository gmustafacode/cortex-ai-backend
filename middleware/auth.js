import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import User from "../models/user.model.js";
import Session from "../models/session.model.js";
import { hashToken } from "../utils/encryption.js";
import { resolveWorkspaceOwnerId } from "../lib/rbac.js";

const authMiddleware = async (req, res, next) => {
    try {
        const authHeader = req.headers.authorization || "";
        const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
        if (!token) return res.status(401).json({ success: false, message: "Unauthenticated", code: "MISSING_TOKEN" });

        const decodedData = jwt.verify(token, process.env.JWT_SECRET);
        const userId = decodedData?.id || decodedData?._id || decodedData?.userId;
        if (!userId) return res.status(401).json({ success: false, message: "Unauthenticated", code: "INVALID_TOKEN" });

        req.userId = userId.toString();
        req.token = token;
        req.user = null;

        if (mongoose.connection.readyState !== 1) {
            return res.status(503).json({
                success: false,
                message: "Service temporarily unavailable",
                code: "DB_UNAVAILABLE",
                retryable: true,
            });
        }

        // Check revoked session token
        const revoked = await Session.findOne({ tokenHash: hashToken(token), revoked: true }).lean().catch(() => null);
        if (revoked) {
            return res.status(401).json({ success: false, message: "Session has been logged out", code: "SESSION_REVOKED" });
        }

        const user = await User.findById(req.userId).select("-password");
        if (!user) return res.status(401).json({ success: false, message: "Token expired or invalid", code: "USER_NOT_FOUND" });
        if (user.status === "suspended") {
            return res.status(403).json({
                success: false,
                message: "Account is suspended. Contact your administrator.",
                code: "ACCOUNT_SUSPENDED",
            });
        }
        if (user.status === "blocked" || user.isBlocked) {
            return res.status(403).json({
                success: false,
                message: user.blockedReason || "Account has been blocked by administrator.",
                code: "ACCOUNT_BLOCKED",
            });
        }

        req.user = user;
        req.workspaceOwnerId = resolveWorkspaceOwnerId(user);
        next();
    } catch (error) {
        return res.status(401).json({
            success: false,
            message: "Token expired or invalid",
            code: "INVALID_TOKEN",
        });
    }
};

export const authenticateUser = authMiddleware;
export default authMiddleware;
