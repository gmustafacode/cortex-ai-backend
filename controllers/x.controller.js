import axios from "axios";
import jwt from "jsonwebtoken";
import SocialAccount from "../models/socialAccount.model.js";
import { encrypt } from "../utils/encryption.js";
import { createOAuthState, consumeOAuthState, generatePKCE } from "../services/oauthState.service.js";
import { envConfig } from "../config/env.js";
import { logAudit } from "../services/audit.service.js";
import { assertConnectAllowed } from "../middleware/platformAccess.js";

const getCallbackUrl = () => process.env.X_CALLBACK_URL || `${envConfig.backendUrl}/api/social/x/callback`;

export const connectX = async (req, res) => {
    try {
        if (!process.env.X_CLIENT_ID) {
            return res.status(503).json({ success: false, message: "X OAuth is not configured." });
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
        if (!(await assertConnectAllowed({ req, res, platform: "x", userId }))) return;

        const { codeVerifier, codeChallenge } = generatePKCE();
        const redirectUri = getCallbackUrl();
        const state = await createOAuthState({
            provider: "x",
            userId,
            codeVerifier,
            redirectUri,
            isMobileFlow: req.query?.mobile === "1",
        });

        const params = new URLSearchParams({
            response_type: "code",
            client_id: process.env.X_CLIENT_ID,
            redirect_uri: redirectUri,
            scope: "tweet.read tweet.write users.read offline.access",
            state,
            code_challenge: codeChallenge,
            code_challenge_method: "S256",
        });

        return res.redirect(`https://twitter.com/i/oauth2/authorize?${params.toString()}`);
    } catch (error) {
        return res.status(500).json({ success: false, message: "Failed to initiate X OAuth", error: error.message });
    }
};

export const xCallback = async (req, res) => {
    const frontendUrl = envConfig.frontendUrl;
    try {
        const { code, state, error, error_description } = req.query;
        if (error) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=${encodeURIComponent(error_description || error)}`);
        }
        if (!code || !state) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=Missing+X+OAuth+code+or+state`);
        }

        const stateRecord = await consumeOAuthState(String(state), "x");
        if (!stateRecord?.codeVerifier) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=Invalid+or+expired+X+OAuth+state`);
        }

        const basicAuth = Buffer.from(`${process.env.X_CLIENT_ID}:${process.env.X_CLIENT_SECRET || ""}`).toString("base64");
        const body = new URLSearchParams({
            grant_type: "authorization_code",
            code: String(code),
            redirect_uri: stateRecord.redirectUri || getCallbackUrl(),
            code_verifier: stateRecord.codeVerifier,
        });

        const tokenRes = await axios.post("https://api.twitter.com/2/oauth2/token", body, {
            headers: {
                "Content-Type": "application/x-www-form-urlencoded",
                Authorization: `Basic ${basicAuth}`,
            },
        });
        const { access_token, refresh_token, expires_in } = tokenRes.data;
        if (!access_token) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=X+token+exchange+failed`);
        }

        const userRes = await axios.get("https://api.twitter.com/2/users/me?user.fields=profile_image_url,name,username", {
            headers: { Authorization: `Bearer ${access_token}` },
        });
        const xUser = userRes.data?.data;

        await SocialAccount.findOneAndUpdate(
            { userId: stateRecord.userId, platform: "x", platformUserId: xUser.id },
            {
                $set: {
                    userId: stateRecord.userId,
                    workspaceOwnerId: stateRecord.userId,
                    platform: "x",
                    platformUserId: xUser.id,
                    platformUsername: xUser.username,
                    username: xUser.username,
                    name: xUser.name,
                    profileImage: xUser.profile_image_url || null,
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
            resourceId: `x:${xUser.id}`,
            workspaceOwnerId: stateRecord.userId,
            metadata: { platform: "x" },
        });

        if (stateRecord.isMobileFlow) {
            return res.redirect("cortexai://auth/callback?platform=x&connected=true");
        }
        return res.redirect(`${frontendUrl}/dashboard/connect?connected=x`);
    } catch (error) {
        return res.redirect(`${frontendUrl}/dashboard/connect?error=${encodeURIComponent(error.message)}`);
    }
};

export const getXAccount = async (req, res) => {
    try {
        const account = await SocialAccount.findOne({
            userId: req.userId,
            platform: "x",
        }).select("-accessToken -refreshToken -encryptedAccessToken -encryptedRefreshToken");

        if (!account) {
            return res.status(404).json({ success: false, message: "X account not connected" });
        }
        return res.json({ success: true, account });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Failed to get X account" });
    }
};
