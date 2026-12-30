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

const GRAPH_API_VERSION = process.env.FACEBOOK_API_VERSION || "v22.0";
const GRAPH_URL = `https://graph.facebook.com/${GRAPH_API_VERSION}`;
const getRedirectUri = () => process.env.FACEBOOK_REDIRECT_URI || `${envConfig.backendUrl}/api/social/facebook/callback`;

export const connectFacebook = async (req, res) => {
    try {
        if (!process.env.FACEBOOK_APP_ID || !process.env.FACEBOOK_APP_SECRET) {
            return res.status(503).json({ success: false, message: "Facebook OAuth is not configured." });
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
        if (!(await assertConnectAllowed({ req, res, platform: "facebook", userId }))) return;

        const redirectUri = getRedirectUri();
        const state = await createOAuthState({
            provider: "facebook",
            userId,
            redirectUri,
            isMobileFlow: req.query?.mobile === "1",
        });

        const params = new URLSearchParams({
            client_id: process.env.FACEBOOK_APP_ID,
            redirect_uri: redirectUri,
            response_type: "code",
            state,
        });

        // Support Facebook Login for Business (config_id) when configured, otherwise standard scopes
        if (process.env.FACEBOOK_CONFIG_ID?.trim()) {
            params.set("config_id", process.env.FACEBOOK_CONFIG_ID.trim());
            params.set("override_default_response_type", "true");
            params.set("prompt", "login");
        } else {
            params.set(
                "scope",
                [
                    "pages_show_list",
                    "pages_read_engagement",
                    "pages_read_user_content",
                    "pages_manage_posts",
                    "pages_manage_engagement",
                    "pages_manage_metadata",
                    "publish_video",
                    "read_insights",
                    "business_management",
                ].join(",")
            );
        }

        return res.redirect(`https://www.facebook.com/${GRAPH_API_VERSION}/dialog/oauth?${params.toString()}`);
    } catch (error) {
        return res.status(500).json({ success: false, message: "Facebook connect failed", error: error.message });
    }
};

export const facebookCallback = async (req, res) => {
    const frontendUrl = envConfig.frontendUrl;
    try {
        const { code, state, error, error_description } = req.query;
        if (error) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=${encodeURIComponent(error_description || error)}`);
        }
        if (!code || !state) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=Missing+OAuth+code+or+state`);
        }

        const stateRecord = await consumeOAuthState(String(state), "facebook");
        if (!stateRecord) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=Invalid+or+expired+OAuth+state`);
        }

        const tokenRes = await axios.get(`${GRAPH_URL}/oauth/access_token`, {
            params: {
                client_id: process.env.FACEBOOK_APP_ID,
                client_secret: process.env.FACEBOOK_APP_SECRET,
                redirect_uri: stateRecord.redirectUri || getRedirectUri(),
                code: String(code),
            },
        });
        const shortToken = tokenRes.data?.access_token;
        if (!shortToken) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=Facebook+access+token+missing`);
        }

        // Exchange for long-lived user token
        const longRes = await axios.get(`${GRAPH_URL}/oauth/access_token`, {
            params: {
                grant_type: "fb_exchange_token",
                client_id: process.env.FACEBOOK_APP_ID,
                client_secret: process.env.FACEBOOK_APP_SECRET,
                fb_exchange_token: shortToken,
            },
        }).catch(() => ({ data: { access_token: shortToken, expires_in: 5184000 } }));
        const accessToken = longRes.data?.access_token || shortToken;

        const profileRes = await axios.get(`${GRAPH_URL}/me`, {
            params: { fields: "id,name,picture", access_token: accessToken },
        });
        const pagesRes = await axios.get(`${GRAPH_URL}/me/accounts`, {
            params: { fields: "id,name,access_token,category,tasks", access_token: accessToken },
        }).catch(() => ({ data: { data: [] } }));

        // Encrypt every Facebook Page access token at rest
        const pages = (pagesRes.data?.data || []).map((p) => ({
            id: p.id,
            name: p.name,
            category: p.category || null,
            tasks: p.tasks || [],
            encryptedAccessToken: p.access_token ? encrypt(p.access_token) : null,
        }));

        const connectingUser = await User.findById(stateRecord.userId).lean();
        const ownerId = connectingUser ? resolveWorkspaceOwnerId(connectingUser) : String(stateRecord.userId);
        const accountCheck = await checkConnectedAccountLimit(ownerId, {
            userId: stateRecord.userId,
            platform: "facebook",
            platformUserId: profileRes.data.id,
        });
        if (!accountCheck.allowed) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=${encodeURIComponent(accountCheck.message || "Connected account limit reached")}`);
        }

        await SocialAccount.findOneAndUpdate(
            { userId: stateRecord.userId, platform: "facebook", platformUserId: profileRes.data.id },
            {
                $set: {
                    userId: stateRecord.userId,
                    workspaceOwnerId: stateRecord.userId,
                    platform: "facebook",
                    platformUserId: profileRes.data.id,
                    name: profileRes.data.name,
                    username: profileRes.data.name,
                    profileImage: profileRes.data.picture?.data?.url || null,
                    encryptedAccessToken: encrypt(accessToken),
                    accessToken: null,
                    tokenExpiresAt: longRes.data?.expires_in ? new Date(Date.now() + Number(longRes.data.expires_in) * 1000) : null,
                    isConnected: true,
                    status: "active",
                    lastHealthStatus: "healthy",
                    lastHealthCheckAt: new Date(),
                    metadata: { pages },
                },
            },
            { upsert: true, new: true }
        );

        await logAudit({
            action: "social.connect",
            resourceType: "social_account",
            resourceId: `facebook:${profileRes.data.id}`,
            workspaceOwnerId: stateRecord.userId,
            metadata: { platform: "facebook", pageCount: pages.length },
        });

        if (stateRecord.isMobileFlow) {
            return res.redirect("cortexai://auth/callback?platform=facebook&connected=true");
        }
        return res.redirect(`${frontendUrl}/dashboard/connect?connected=facebook`);
    } catch (error) {
        return res.redirect(`${frontendUrl}/dashboard/connect?error=${encodeURIComponent(error.message)}`);
    }
};
