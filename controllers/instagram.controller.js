import axios from "axios";
import jwt from "jsonwebtoken";
import SocialAccount from "../models/socialAccount.model.js";
import User from "../models/user.model.js";
import { encrypt } from "../utils/encryption.js";
import { createOAuthState, consumeOAuthState } from "../services/oauthState.service.js";
import { envConfig } from "../config/env.js";
import { logAudit } from "../services/audit.service.js";
import { assertConnectAllowed } from "../middleware/platformAccess.js";
import { resolveWorkspaceOwnerId } from "../lib/rbac.js";
import { checkConnectedAccountLimit } from "../services/quota.service.js";

const AUTH_URL = "https://www.instagram.com/oauth/authorize";
const SHORT_TOKEN_URL = "https://api.instagram.com/oauth/access_token";
const LONG_TOKEN_URL = "https://graph.instagram.com/access_token";

const INSTAGRAM_SCOPES = [
    "instagram_business_basic",
    "instagram_business_content_publish",
    "instagram_business_manage_comments",
    "instagram_business_manage_insights",
];

const getRedirectUri = () =>
    (process.env.INSTAGRAM_REDIRECT_URI || `${envConfig.backendUrl}/api/social/instagram/callback`).trim();

export const connectInstagram = async (req, res) => {
    try {
        if (!process.env.INSTAGRAM_APP_ID || !process.env.INSTAGRAM_APP_SECRET) {
            return res.status(503).json({ success: false, message: "Instagram OAuth is not configured." });
        }

        const redirectUri = getRedirectUri();
        if (!/^https:\/\//i.test(redirectUri)) {
            return res.status(400).json({
                success: false,
                code: "INSTAGRAM_HTTPS_REDIRECT_REQUIRED",
                message: `Instagram OAuth requires an HTTPS redirect_uri registered in your Meta Developer App (Instagram → API setup with Instagram login → OAuth redirect URIs). Current INSTAGRAM_REDIRECT_URI: "${redirectUri}". Use your deployed HTTPS URL (e.g. https://your-backend.vercel.app/api/social/instagram/callback) or an HTTPS tunnel (e.g. ngrok/Cloudflare Tunnel).`,
            });
        }

        let userId = req.userId || null;
        const token = req.query?.token || (req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7) : null);
        if (!userId && token) {
            try {
                const decoded = jwt.verify(String(token), process.env.JWT_SECRET);
                userId = decoded?.id || decoded?._id || null;
            } catch {
                return res.status(401).json({ success: false, message: "Invalid session token" });
            }
        }
        if (!userId) return res.status(401).json({ success: false, message: "Authentication required" });
        if (!(await assertConnectAllowed({ req, res, platform: "instagram", userId }))) return;

        const state = await createOAuthState({
            provider: "instagram",
            userId,
            redirectUri,
            isMobileFlow: req.query?.mobile === "1",
        });

        const params = new URLSearchParams({
            client_id: process.env.INSTAGRAM_APP_ID,
            redirect_uri: redirectUri,
            response_type: "code",
            scope: INSTAGRAM_SCOPES.join(","),
            state,
        });

        return res.redirect(`${AUTH_URL}?${params.toString()}`);
    } catch (error) {
        return res.status(500).json({ success: false, message: "Instagram connect failed", error: error.message });
    }
};

export const instagramCallback = async (req, res) => {
    const frontendUrl = envConfig.frontendUrl;
    try {
        const { code, state, error, error_description } = req.query;
        if (error) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=${encodeURIComponent(error_description || error)}`);
        }
        if (!code || !state) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=Missing+OAuth+code+or+state`);
        }

        const stateRecord = await consumeOAuthState(String(state), "instagram");
        if (!stateRecord) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=Invalid+or+expired+OAuth+state`);
        }

        const shortRes = await axios.post(
            SHORT_TOKEN_URL,
            new URLSearchParams({
                client_id: process.env.INSTAGRAM_APP_ID,
                client_secret: process.env.INSTAGRAM_APP_SECRET,
                grant_type: "authorization_code",
                redirect_uri: stateRecord.redirectUri || getRedirectUri(),
                code: String(code),
            }),
            { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
        );

        const shortToken = shortRes.data?.access_token;
        const instagramUserId = shortRes.data?.user_id;
        if (!shortToken) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=Instagram+token+exchange+failed`);
        }

        const longRes = await axios.get(LONG_TOKEN_URL, {
            params: {
                grant_type: "ig_exchange_token",
                client_secret: process.env.INSTAGRAM_APP_SECRET,
                access_token: shortToken,
            },
        }).catch(() => ({ data: { access_token: shortToken, expires_in: 5184000 } }));

        const accessToken = longRes.data?.access_token || shortToken;
        const apiVersion = process.env.INSTAGRAM_API_VERSION || "v22.0";

        const profileRes = await axios.get(`https://graph.instagram.com/${apiVersion}/me`, {
            params: { fields: "user_id,username,name,account_type,profile_picture_url", access_token: accessToken },
        });
        const profile = profileRes.data || {};
        const platformUserId = String(profile.user_id || instagramUserId || profile.id);

        const connectingUser = await User.findById(stateRecord.userId).lean();
        const ownerId = connectingUser ? resolveWorkspaceOwnerId(connectingUser) : String(stateRecord.userId);
        const accountCheck = await checkConnectedAccountLimit(ownerId, {
            userId: stateRecord.userId,
            platform: "instagram",
            platformUserId,
        });
        if (!accountCheck.allowed) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=${encodeURIComponent(accountCheck.message || "Connected account limit reached")}`);
        }

        const account = await SocialAccount.findOneAndUpdate(
            { userId: stateRecord.userId, platform: "instagram", platformUserId },
            {
                $set: {
                    userId: stateRecord.userId,
                    workspaceOwnerId: stateRecord.userId,
                    platform: "instagram",
                    platformUserId,
                    platformUsername: profile.username || platformUserId,
                    username: profile.username || platformUserId,
                    name: profile.name || profile.username || "Instagram Account",
                    profileImage: profile.profile_picture_url || null,
                    encryptedAccessToken: encrypt(accessToken),
                    accessToken: null,
                    tokenExpiresAt: longRes.data?.expires_in ? new Date(Date.now() + Number(longRes.data.expires_in) * 1000) : null,
                    isConnected: true,
                    status: "active",
                    lastHealthStatus: "healthy",
                    lastHealthCheckAt: new Date(),
                    metadata: {
                        accountType: profile.account_type || null,
                        instagramUserId: String(instagramUserId || platformUserId),
                    },
                },
            },
            { new: true, upsert: true }
        );

        await logAudit({
            action: "social.connect",
            resourceType: "social_account",
            resourceId: `instagram:${platformUserId}`,
            workspaceOwnerId: stateRecord.userId,
            metadata: { platform: "instagram" },
        });

        if (stateRecord.isMobileFlow) {
            return res.redirect("cortexai://auth/callback?platform=instagram&connected=true");
        }
        return res.redirect(`${frontendUrl}/dashboard/connect?connected=instagram&name=${encodeURIComponent(account.username || account.name || "Instagram")}`);
    } catch (error) {
        return res.redirect(`${frontendUrl}/dashboard/connect?error=${encodeURIComponent(error?.message || "Instagram OAuth failed")}`);
    }
};
