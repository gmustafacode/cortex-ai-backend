import SocialAccount from "../models/socialAccount.model.js";
import User from "../models/user.model.js";
import { encrypt } from "../utils/encryption.js";
import { createOAuthState, consumeOAuthState, generatePKCE } from "../services/oauthState.service.js";
import { getAdapter } from "../integrations/registry.js";
import { resolveAccountAccessToken } from "../integrations/adapter.interface.js";
import { resolveWorkspaceOwnerId } from "../lib/rbac.js";
import { checkConnectedAccountLimit } from "../services/quota.service.js";
import { envConfig } from "../config/env.js";
import { logAudit } from "../services/audit.service.js";
import { assertConnectAllowed } from "../middleware/platformAccess.js";
import jwt from "jsonwebtoken";

/**
 * Shared OAuth controller factory for YouTube, TikTok, and Threads.
 * Enforces opaque MongoDB-backed CSRF state + PKCE + AES-256-GCM encrypted token storage.
 */
export function buildOAuthHandlers(platform) {
    const adapter = getAdapter(platform);

    const connect = async (req, res) => {
        try {
            if (!adapter.isConfigured()) {
                return res.status(503).json({
                    success: false,
                    code: "PLATFORM_NOT_CONFIGURED",
                    message: `${adapter.label} OAuth credentials are not configured on this server.`,
                });
            }

            // Require authenticated user (via Bearer header or short-lived query token for browser redirect)
            let userId = req.userId || null;
            if (!userId && req.query.token) {
                try {
                    const decoded = jwt.verify(String(req.query.token), process.env.JWT_SECRET);
                    userId = decoded?.id || decoded?._id || null;
                } catch {
                    return res.status(401).json({ success: false, message: "Invalid authentication token" });
                }
            }
            if (!userId) return res.status(401).json({ success: false, message: "Authentication required" });
            if (!(await assertConnectAllowed({ req, res, platform, userId }))) return;

            const pkce = platform === "tiktok" ? generatePKCE() : null;
            const redirectUri = typeof adapter.getRedirectUri === "function" ? adapter.getRedirectUri() : null;
            const state = await createOAuthState({
                provider: platform,
                userId,
                codeVerifier: pkce?.codeVerifier || null,
                redirectUri,
                isMobileFlow: req.query.mobile === "1",
            });

            const authUrl = adapter.getAuthUrl({ state, codeChallenge: pkce?.codeChallenge, redirectUri });
            if (typeof adapter.getDiagnostics === "function") {
                console.log(`[${platform.toUpperCase()} OAuth Diagnostics]`, JSON.stringify({
                    endpoint: req.originalUrl?.split("?")[0] || `/api/social/${platform}/connect`,
                    ...adapter.getDiagnostics(redirectUri),
                }));
            }
            if (req.query.format === "json") {
                return res.json({ success: true, authUrl });
            }
            return res.redirect(authUrl);
        } catch (err) {
            return res.status(err.status || 500).json({ success: false, message: err.message });
        }
    };

    const callback = async (req, res) => {
        const frontendUrl = envConfig.frontendUrl;
        try {
            const { code, state, error, error_description } = req.query;
            if (error) {
                return res.redirect(`${frontendUrl}/dashboard/connect?error=${encodeURIComponent(error_description || error)}`);
            }
            if (!code || !state) {
                return res.redirect(`${frontendUrl}/dashboard/connect?error=Missing+OAuth+code+or+state`);
            }

            const stateRecord = await consumeOAuthState(String(state), platform);
            if (!stateRecord) {
                return res.redirect(`${frontendUrl}/dashboard/connect?error=Invalid+or+expired+OAuth+state`);
            }

            const tokenData = await adapter.exchangeCode({
                code: String(code),
                codeVerifier: stateRecord.codeVerifier,
                redirectUri: stateRecord.redirectUri,
            });
            const accessToken = tokenData.access_token;
            if (!accessToken) {
                return res.redirect(`${frontendUrl}/dashboard/connect?error=Provider+did+not+return+access+token`);
            }

            const profile = await adapter.getProfile(accessToken);
            const expiresAt = tokenData.expires_in
                ? new Date(Date.now() + Number(tokenData.expires_in) * 1000)
                : null;

            const connectingUser = await User.findById(stateRecord.userId).lean();
            const ownerId = connectingUser ? resolveWorkspaceOwnerId(connectingUser) : String(stateRecord.userId);
            const accountCheck = await checkConnectedAccountLimit(ownerId, {
                userId: stateRecord.userId,
                platform,
                platformUserId: profile.platformUserId,
            });
            if (!accountCheck.allowed) {
                return res.redirect(`${frontendUrl}/dashboard/connect?error=${encodeURIComponent(accountCheck.message || "Connected account limit reached")}`);
            }

            await SocialAccount.findOneAndUpdate(
                { userId: stateRecord.userId, platform, platformUserId: profile.platformUserId },
                {
                    $set: {
                        userId: stateRecord.userId,
                        workspaceOwnerId: stateRecord.userId,
                        platform,
                        platformUserId: profile.platformUserId,
                        platformUsername: profile.username,
                        username: profile.username,
                        name: profile.name,
                        profileImage: profile.profileImage,
                        encryptedAccessToken: encrypt(accessToken),
                        encryptedRefreshToken: tokenData.refresh_token ? encrypt(tokenData.refresh_token) : null,
                        accessToken: null,
                        refreshToken: null,
                        tokenExpiresAt: expiresAt,
                        isConnected: true,
                        status: "active",
                        lastHealthStatus: "healthy",
                        lastHealthCheckAt: new Date(),
                        metadata: profile.metadata || {},
                    },
                },
                { upsert: true, new: true }
            );

            await logAudit({
                action: "social.connect",
                resourceType: "social_account",
                resourceId: `${platform}:${profile.platformUserId}`,
                workspaceOwnerId: stateRecord.userId,
                metadata: { platform },
            });

            if (stateRecord.isMobileFlow) {
                return res.redirect(`cortexai://auth/callback?platform=${platform}&connected=true`);
            }
            return res.redirect(`${frontendUrl}/dashboard/connect?connected=${platform}`);
        } catch (err) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=${encodeURIComponent(err.message)}`);
        }
    };

    const getStatus = async (req, res) => {
        try {
            const ownerId = resolveWorkspaceOwnerId(req.user);
            const account = await SocialAccount.findOne({
                userId: { $in: [String(req.user._id), ownerId] },
                platform,
                isConnected: true,
            }).select("-encryptedAccessToken -encryptedRefreshToken -accessToken -refreshToken").lean();

            res.json({
                success: true,
                platform,
                configured: adapter.isConfigured(),
                connected: Boolean(account),
                account: account || null,
            });
        } catch (err) {
            res.status(500).json({ success: false, message: err.message });
        }
    };

    const getAnalytics = async (req, res) => {
        try {
            const account = await SocialAccount.findOne({ userId: req.userId, platform, isConnected: true });
            if (!account) return res.status(404).json({ success: false, message: `${adapter.label} account not connected.` });
            const token = typeof adapter.ensureValidAccessToken === "function"
                ? await adapter.ensureValidAccessToken(account)
                : resolveAccountAccessToken(account);
            if (!adapter.getAnalytics) return res.json({ success: true, analytics: null, message: "Analytics not supported by this adapter." });
            const analytics = await adapter.getAnalytics({ account, accessToken: token });
            res.json({ success: true, platform, analytics });
        } catch (err) {
            res.status(err.status || 500).json({ success: false, message: err.message, code: err.code });
        }
    };

    return { connect, callback, getStatus, getAnalytics };
}
