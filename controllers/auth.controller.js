import crypto from "crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import User from "../models/user.model.js";
import Workspace from "../models/workspace.model.js";
import Session from "../models/session.model.js";
import AuthToken from "../models/authToken.model.js";
import { DEFAULT_ROLE, effectivePermissions, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import { hashToken } from "../utils/encryption.js";
import { envConfig } from "../config/env.js";
import { sendEmail } from "../services/mail.service.js";
import { logAudit } from "../services/audit.service.js";
import { getOrCreateSubscription } from "../services/quota.service.js";

function authResponse(user, token) {
    const { role, permissions } = effectivePermissions(user);
    return {
        success: true,
        user: {
            id: user._id,
            name: user.name,
            email: user.email,
            image: user.image,
            emailVerified: user.emailVerified || null,
            providers: user.providers,
            role,
            permissions,
            status: user.status || "active",
            workspace: user.workspace || null,
        },
        token,
    };
}

async function issueSession(user, req) {
    const expiresIn = envConfig.jwtExpiresIn;
    const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn });
    const decoded = jwt.decode(token);
    const expiresAt = decoded?.exp ? new Date(decoded.exp * 1000) : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await Session.create({
        userId: user._id,
        tokenHash: hashToken(token),
        revoked: false,
        userAgent: req?.headers?.["user-agent"] || null,
        ipAddress: req?.ip || req?.socket?.remoteAddress || null,
        expiresAt,
    }).catch(() => {});
    return token;
}

export const register = async (req, res) => {
    try {
        const name = req.body.name?.trim();
        const email = req.body.email?.trim().toLowerCase();
        const password = req.body.password;
        if (!name || !email || !password || password.length < 8) {
            return res.status(400).json({
                success: false,
                message: "Name, email, and a password of at least 8 characters are required.",
            });
        }
        const existingUser = await User.findOne({ email });
        if (existingUser) return res.status(409).json({ success: false, message: "User already exists." });

        const hashedPassword = await bcrypt.hash(password, 12);
        const newUser = await User.create({
            name,
            email,
            password: hashedPassword,
            role: DEFAULT_ROLE, // Workspace-scoped ADMIN only; never accepts client role.
            workspace: { owner: "self", name },
            providers: [{ provider: "email", providerId: email }],
        });

        const saved = await User.findByIdAndUpdate(
            newUser._id,
            { $set: { "workspace.owner": newUser._id.toString() } },
            { new: true }
        );

        await Workspace.findOneAndUpdate(
            { ownerId: saved._id },
            { $setOnInsert: { ownerId: saved._id, name: `${name}'s Workspace`, slug: `ws-${saved._id}` } },
            { upsert: true, new: true }
        ).catch(() => {});
        await getOrCreateSubscription(saved._id.toString()).catch(() => {});

        // Email verification token (sent if RESEND_API_KEY configured)
        const verifyRaw = crypto.randomBytes(32).toString("hex");
        await AuthToken.create({
            userId: saved._id,
            type: "email_verification",
            tokenHash: hashToken(verifyRaw),
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        }).catch(() => {});
        const verifyUrl = `${envConfig.frontendUrl}/verify-email?token=${verifyRaw}`;
        await sendEmail({
            to: email,
            subject: "Verify your Cortex AI email",
            html: `<p>Welcome to Cortex AI, ${name}! Verify your email: <a href="${verifyUrl}">${verifyUrl}</a></p>`,
        });

        const token = await issueSession(saved, req);
        await logAudit({ req, actor: saved, action: "auth.register", resourceType: "user", resourceId: saved._id });
        res.status(201).json(authResponse(saved, token));
    } catch (error) {
        if (error?.code === 11000) return res.status(409).json({ success: false, message: "User already exists." });
        res.status(500).json({ success: false, message: "Registration failed", error: error.message });
    }
};

export const login = async (req, res) => {
    try {
        const email = req.body.email?.trim().toLowerCase();
        const password = req.body.password;
        if (!email || !password) return res.status(400).json({ success: false, message: "Email and password are required." });
        const user = await User.findOne({ email });
        if (!user) return res.status(401).json({ success: false, message: "Invalid credentials." });
        if (!user.password) {
            return res.status(400).json({
                success: false,
                message: "This account uses social login. Please sign in with Google or GitHub.",
            });
        }
        if (user.status === "suspended") {
            return res.status(403).json({
                success: false,
                message: "Account is suspended. Contact your administrator.",
                code: "ACCOUNT_SUSPENDED",
            });
        }

        const isPasswordCorrect = await bcrypt.compare(password, user.password);
        if (!isPasswordCorrect) {
            await logAudit({ req, actor: user, action: "auth.login", outcome: "failure", metadata: { email } });
            return res.status(401).json({ success: false, message: "Invalid credentials." });
        }

        // Ensure workspace doc exists for legacy accounts
        const ownerId = resolveWorkspaceOwnerId(user);
        if (ownerId === String(user._id)) {
            await Workspace.findOneAndUpdate(
                { ownerId: user._id },
                { $setOnInsert: { ownerId: user._id, name: user.workspace?.name || `${user.name}'s Workspace` } },
                { upsert: true }
            ).catch(() => {});
        }

        const token = await issueSession(user, req);
        await logAudit({ req, actor: user, action: "auth.login", resourceType: "session" });
        res.status(200).json(authResponse(user, token));
    } catch (error) {
        res.status(500).json({ success: false, message: "Login failed", error: error.message });
    }
};

export const logout = async (req, res) => {
    try {
        if (req.token) {
            await Session.findOneAndUpdate(
                { tokenHash: hashToken(req.token) },
                { $set: { revoked: true, revokedAt: new Date() } },
                { upsert: true, setDefaultsOnInsert: true }
            ).catch(() => {});
        }
        await logAudit({ req, action: "auth.logout", resourceType: "session" });
        res.status(200).json({ success: true, message: "Logged out successfully." });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

export const forgotPassword = async (req, res) => {
    try {
        const email = req.body.email?.trim().toLowerCase();
        if (!email) return res.status(400).json({ success: false, message: "Email is required." });

        const user = await User.findOne({ email });
        if (user) {
            const rawToken = crypto.randomBytes(32).toString("hex");
            await AuthToken.create({
                userId: user._id,
                type: "password_reset",
                tokenHash: hashToken(rawToken),
                expiresAt: new Date(Date.now() + 60 * 60 * 1000),
            });
            const resetUrl = `${envConfig.frontendUrl}/reset-password?token=${rawToken}`;
            const result = await sendEmail({
                to: email,
                subject: "Reset your Cortex AI password",
                html: `<p>Click to reset your password (expires in 1 hour): <a href="${resetUrl}">${resetUrl}</a></p>`,
            });
            await logAudit({ req, actor: user, action: "auth.forgot_password", metadata: { emailSent: result.sent } });
        }

        // Generic response prevents email enumeration
        res.status(200).json({
            success: true,
            message: "If an account exists for that email, a password reset link has been sent.",
        });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

export const resetPassword = async (req, res) => {
    try {
        const { token, password } = req.body;
        if (!token || !password || password.length < 8) {
            return res.status(400).json({ success: false, message: "Valid token and password (min 8 chars) required." });
        }
        const record = await AuthToken.findOne({
            type: "password_reset",
            tokenHash: hashToken(token),
            usedAt: null,
            expiresAt: { $gt: new Date() },
        });
        if (!record) return res.status(400).json({ success: false, message: "Reset token is invalid or expired." });

        const hashedPassword = await bcrypt.hash(password, 12);
        await User.findByIdAndUpdate(record.userId, { $set: { password: hashedPassword } });
        record.usedAt = new Date();
        await record.save();

        // Revoke all active sessions on password reset
        await Session.updateMany({ userId: record.userId }, { $set: { revoked: true, revokedAt: new Date() } });
        await logAudit({ req, action: "auth.reset_password", resourceType: "user", resourceId: record.userId });

        res.status(200).json({ success: true, message: "Password updated successfully. Please sign in." });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

export const verifyEmail = async (req, res) => {
    try {
        const token = req.query.token || req.body?.token;
        if (!token) return res.status(400).json({ success: false, message: "Verification token required." });

        const record = await AuthToken.findOne({
            type: "email_verification",
            tokenHash: hashToken(token),
            usedAt: null,
            expiresAt: { $gt: new Date() },
        });
        if (!record) return res.status(400).json({ success: false, message: "Verification token is invalid or expired." });

        await User.findByIdAndUpdate(record.userId, { $set: { emailVerified: new Date() } });
        record.usedAt = new Date();
        await record.save();

        res.status(200).json({ success: true, message: "Email verified successfully." });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

export const listSessions = async (req, res) => {
    try {
        const sessions = await Session.find({ userId: req.user._id, revoked: false, expiresAt: { $gt: new Date() } })
            .select("-tokenHash")
            .sort({ createdAt: -1 })
            .lean();
        res.status(200).json({ success: true, sessions });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

export const superAdminConfig = (_req, res) => {
    res.status(200).json({
        success: true,
        mfaRequired: Boolean(process.env.SUPER_ADMIN_MFA_CODE && String(process.env.SUPER_ADMIN_MFA_CODE).trim()),
    });
};

export const superAdminLogin = async (req, res) => {
    try {
        const email = String(req.body?.email || "").trim().toLowerCase();
        const password = String(req.body?.password || "");
        const mfaCode = String(req.body?.mfaCode || "").trim();

        if (!email || !password) {
            return res.status(400).json({ success: false, message: "Email and password are required." });
        }

        const user = await User.findOne({ email });
        if (!user || !user.password) {
            await logAudit({ req, action: "super_admin.login.failed", outcome: "failure", metadata: { email } }).catch(() => {});
            return res.status(401).json({ success: false, message: "Invalid Super Admin credentials." });
        }

        if (user.role !== "SUPER_ADMIN") {
            await logAudit({
                req,
                actor: user,
                action: "super_admin.login.unauthorized_role",
                outcome: "failure",
                metadata: { email, role: user.role },
            }).catch(() => {});
            return res.status(403).json({
                success: false,
                code: "SUPER_ADMIN_REQUIRED",
                message: "Access denied. Only authorized Super Admin accounts can sign in here.",
            });
        }

        if (user.isActive === false || user.status !== "active" || user.isBlocked) {
            return res.status(403).json({
                success: false,
                code: "ACCOUNT_INACTIVE",
                message: "This Super Admin account is inactive or blocked.",
            });
        }

        const isValid = await bcrypt.compare(password, user.password);
        if (!isValid) {
            await logAudit({
                req,
                actor: user,
                action: "super_admin.login.failed",
                outcome: "failure",
                metadata: { email },
            }).catch(() => {});
            return res.status(401).json({ success: false, message: "Invalid Super Admin credentials." });
        }

        const expectedMfa = process.env.SUPER_ADMIN_MFA_CODE ? String(process.env.SUPER_ADMIN_MFA_CODE).trim() : "";
        if (expectedMfa) {
            const suppliedBuf = Buffer.from(mfaCode);
            const expectedBuf = Buffer.from(expectedMfa);
            if (!mfaCode || suppliedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(suppliedBuf, expectedBuf)) {
                await logAudit({
                    req,
                    actor: user,
                    action: "super_admin.login.mfa_failed",
                    outcome: "failure",
                    metadata: { email },
                }).catch(() => {});
                return res.status(401).json({
                    success: false,
                    code: "MFA_REQUIRED",
                    message: "Valid Super Admin verification code is required.",
                });
            }
        }

        const token = jwt.sign({ id: user._id, role: user.role, superAdminSession: true }, process.env.JWT_SECRET, {
            expiresIn: "7d",
        });

        await Session.create({
            userId: user._id,
            tokenHash: hashToken(token),
            userAgent: req.headers["user-agent"] || "super-admin-console",
            ipAddress: req.ip,
            expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        }).catch(() => {});

        await User.updateOne(
            { _id: user._id },
            { $set: { lastSuperAdminLoginAt: new Date(), lastLoginAt: new Date(), failedLoginAttempts: 0, lockUntil: null } }
        ).catch(() => {});

        await logAudit({
            req,
            actor: user,
            action: "super_admin.login.success",
            resourceType: "session",
            metadata: { email },
        }).catch(() => {});

        const safeUser = {
            id: user._id,
            _id: user._id,
            name: user.name,
            email: user.email,
            role: user.role,
            workspaceRole: user.workspaceRole || "ORG_OWNER",
            permissions: effectivePermissions(user),
            workspace: user.workspace || null,
            image: user.image,
        };

        res.status(200).json({ success: true, user: safeUser, token });
    } catch (error) {
        console.error("Super Admin Login Error:", error.message);
        res.status(500).json({ success: false, message: "Super Admin authentication failed." });
    }
};
