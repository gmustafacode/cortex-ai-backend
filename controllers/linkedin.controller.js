import axios from "axios";
import jwt from "jsonwebtoken";
import SocialAccount from "../models/socialAccount.model.js";
import User from "../models/user.model.js";
import { encrypt } from "../utils/encryption.js";
import { createOAuthState, consumeOAuthState } from "../services/oauthState.service.js";
import { envConfig } from "../config/env.js";
import { logAudit } from "../services/audit.service.js";
import { getLinkedInAccount, withTokenRefresh } from "./linkedin/helpers.js";
import { assertConnectAllowed } from "../middleware/platformAccess.js";
import { resolveWorkspaceOwnerId } from "../lib/rbac.js";
import { checkConnectedAccountLimit } from "../services/quota.service.js";

const getRedirectUri = () => process.env.LINKEDIN_REDIRECT_URI || `${envConfig.backendUrl}/api/social/linkedin/callback`;

export const connectLinkedIn = async (req, res) => {
    try {
        if (!process.env.LINKEDIN_CLIENT_ID || !process.env.LINKEDIN_CLIENT_SECRET) {
            return res.status(503).json({ success: false, message: "LinkedIn OAuth is not configured." });
        }
        let userId = req.userId || null;
        const token = req.query.token || (req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7) : null);
        if (!userId && token) {
            try {
                const decoded = jwt.verify(String(token), process.env.JWT_SECRET);
                userId = decoded?.id || decoded?._id || null;
            } catch {
                return res.status(401).json({ success: false, message: "Invalid session token" });
            }
        }
        if (!userId) return res.status(401).json({ success: false, message: "Authentication required" });
        if (!(await assertConnectAllowed({ req, res, platform: "linkedin", userId }))) return;

        // Opaque single-use CSRF state stored in MongoDB — never leaks JWT in URLs
        const state = await createOAuthState({
            provider: "linkedin",
            userId,
            redirectUri: getRedirectUri(),
            isMobileFlow: req.query.mobile === "1",
        });

        const params = new URLSearchParams({
            response_type: "code",
            client_id: process.env.LINKEDIN_CLIENT_ID,
            redirect_uri: getRedirectUri(),
            scope: "openid profile email w_member_social",
            state,
        });

        return res.redirect(`https://www.linkedin.com/oauth/v2/authorization?${params.toString()}`);
    } catch (error) {
        return res.status(500).json({ success: false, message: "Failed to initiate LinkedIn OAuth", error: error.message });
    }
};

export const linkedInCallback = async (req, res) => {
    const frontendUrl = envConfig.frontendUrl;
    try {
        const { code, error, error_description, state } = req.query;
        if (error) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=${encodeURIComponent(error_description || error)}`);
        }
        if (!code || !state) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=Missing+authorization+code+or+state`);
        }

        const stateRecord = await consumeOAuthState(String(state), "linkedin");
        if (!stateRecord) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=Invalid+or+expired+OAuth+state`);
        }

        const params = new URLSearchParams({
            grant_type: "authorization_code",
            code: String(code),
            client_id: process.env.LINKEDIN_CLIENT_ID,
            client_secret: process.env.LINKEDIN_CLIENT_SECRET,
            redirect_uri: stateRecord.redirectUri || getRedirectUri(),
        });

        const tokenResponse = await axios.post("https://www.linkedin.com/oauth/v2/accessToken", params, {
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
        });
        const { access_token, refresh_token, expires_in } = tokenResponse.data;
        if (!access_token) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=LinkedIn+token+exchange+failed`);
        }

        const userResponse = await axios.get("https://api.linkedin.com/v2/userinfo", {
            headers: { Authorization: `Bearer ${access_token}` },
        });
        const profile = userResponse.data;
        const platformUserId = profile.sub;

        const connectingUser = await User.findById(stateRecord.userId).lean();
        const ownerId = connectingUser ? resolveWorkspaceOwnerId(connectingUser) : String(stateRecord.userId);
        const accountCheck = await checkConnectedAccountLimit(ownerId, {
            userId: stateRecord.userId,
            platform: "linkedin",
            platformUserId,
        });
        if (!accountCheck.allowed) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=${encodeURIComponent(accountCheck.message || "Connected account limit reached")}`);
        }

        await SocialAccount.findOneAndUpdate(
            { userId: stateRecord.userId, platform: "linkedin", platformUserId },
            {
                $set: {
                    userId: stateRecord.userId,
                    workspaceOwnerId: stateRecord.userId,
                    platform: "linkedin",
                    platformUserId,
                    platformUsername: profile.email || profile.name,
                    name: profile.name,
                    username: profile.email || profile.name,
                    profileImage: profile.picture || null,
                    encryptedAccessToken: encrypt(access_token),
                    encryptedRefreshToken: refresh_token ? encrypt(refresh_token) : null,
                    accessToken: null,
                    refreshToken: null,
                    tokenExpiresAt: expires_in ? new Date(Date.now() + Number(expires_in) * 1000) : null,
                    isConnected: true,
                    status: "active",
                    lastHealthStatus: "healthy",
                    lastHealthCheckAt: new Date(),
                },
            },
            { upsert: true, new: true }
        );

        await logAudit({
            action: "social.connect",
            resourceType: "social_account",
            resourceId: `linkedin:${platformUserId}`,
            workspaceOwnerId: stateRecord.userId,
            metadata: { platform: "linkedin" },
        });

        if (stateRecord.isMobileFlow) {
            return res.redirect("cortexai://auth/callback?platform=linkedin&connected=true");
        }
        return res.redirect(`${frontendUrl}/dashboard/connect?connected=linkedin`);
    } catch (error) {
        return res.redirect(`${frontendUrl}/dashboard/connect?error=${encodeURIComponent(error.message)}`);
    }
};

export const getLinkedInProfile = async (req, res) => {
    try {
        const profile = await withTokenRefresh(req, async ({ accessToken }) => {
            const response = await axios.get("https://api.linkedin.com/v2/userinfo", {
                headers: { Authorization: `Bearer ${accessToken}` },
            });
            return response.data;
        });
        return res.status(200).json({ success: true, profile });
    } catch (error) {
        return res.status(error.statusCode || (error.code === "LINKEDIN_REAUTH_REQUIRED" ? 401 : 500)).json({
            success: false,
            message: error.message,
            code: error.code,
            requiresReconnect: Boolean(error.requiresReconnect),
        });
    }
};
