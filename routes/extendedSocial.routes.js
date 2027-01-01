import express from "express";
import jwt from "jsonwebtoken";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { verifyPlatformAccess, assertConnectAllowed } from "../middleware/platformAccess.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import { EXTENDED_ADAPTER_MAP, setDynamicPlatformCredentials } from "../integrations/extended.adapters.js";
import { createOAuthState, consumeOAuthState, generatePKCE } from "../services/oauthState.service.js";
import { decrypt, encrypt, isEncrypted } from "../utils/encryption.js";
import { envConfig } from "../config/env.js";
import SocialAccount from "../models/socialAccount.model.js";
import PlatformConfiguration from "../models/platformConfiguration.model.js";
import User from "../models/user.model.js";
import { publishPost } from "../services/posting.service.js";
import { checkConnectedAccountLimit, reservePostCredit, commitPostCredit, releasePostCredit } from "../services/quota.service.js";
import { logAudit } from "../services/audit.service.js";

const router = express.Router();

function resolveExtAdapter(req, res) {
    const platform = String(req.params.platform || "").toLowerCase();
    const adapter = EXTENDED_ADAPTER_MAP[platform];
    if (!adapter) {
        res.status(404).json({ success: false, message: `Unsupported platform: ${platform}` });
        return null;
    }
    return adapter;
}

async function hydratePlatformSecretsFromDb(platform) {
    try {
        const cfg = await PlatformConfiguration.findOne({ platform }).select("+encryptedCredentials").lean();
        if (!cfg?.encryptedCredentials || typeof cfg.encryptedCredentials !== "object") return;
        const plain = {};
        for (const [k, v] of Object.entries(cfg.encryptedCredentials)) {
            if (!v) continue;
            plain[k] = isEncrypted(v) ? decrypt(v) : String(v);
        }
        setDynamicPlatformCredentials(platform, plain);
    } catch { /* fallback to process.env */ }
}

// OAuth initiation (supports ?token= for browser redirect, ?format=json, and PKCE for adapters like Kick)
router.get("/:platform/connect", async (req, res) => {
    const adapter = resolveExtAdapter(req, res);
    if (!adapter) return;
    try {
        await hydratePlatformSecretsFromDb(adapter.platform);
        let userId = req.user?._id || req.userId || null;
        const bearer = req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7) : null;
        const tok = req.query.token || bearer;
        if (!userId && tok) {
            try {
                const decoded = jwt.verify(String(tok), process.env.JWT_SECRET);
                userId = decoded.id || decoded._id || decoded.userId;
            } catch {
                return res.status(401).json({ success: false, message: "Invalid session token." });
            }
        }
        if (!userId) return res.status(401).json({ success: false, message: "Authentication required." });
        if (!(await assertConnectAllowed({ req, res, platform: adapter.platform, userId }))) return;
        if (adapter.authType !== "oauth2") {
            return res.status(400).json({
                success: false,
                code: "CREDENTIAL_AUTH_REQUIRED",
                authType: adapter.authType,
                credentialFields: adapter.credentialFields,
                message: `${adapter.label} uses ${adapter.authType} authentication via POST /api/social/ext/${adapter.platform}/connect-credentials.`,
            });
        }
        const pkce = adapter.pkce ? generatePKCE() : null;
        const redirectUri = typeof adapter.getRedirectUri === "function" ? adapter.getRedirectUri() : null;
        const state = await createOAuthState({
            provider: adapter.platform,
            platform: adapter.platform,
            userId: String(userId),
            codeVerifier: pkce?.codeVerifier || null,
            redirectUri,
            isMobileFlow: req.query.mobile === "1",
        });
        const authUrl = adapter.getAuthUrl({ state, codeChallenge: pkce?.codeChallenge, redirectUri });
        if (req.query.format === "json") {
            return res.json({ success: true, authUrl });
        }
        return res.redirect(authUrl);
    } catch (err) {
        return res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/:platform/callback", async (req, res) => {
    const adapter = resolveExtAdapter(req, res);
    if (!adapter) return;
    const frontendUrl = envConfig.frontendUrl || process.env.FRONTEND_URL || "http://localhost:5173";
    try {
        await hydratePlatformSecretsFromDb(adapter.platform);
        const { code, state, error, error_description } = req.query;
        if (error) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=${encodeURIComponent(String(error_description || error))}`);
        }
        if (!code || !state) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=Missing+OAuth+code+or+state`);
        }
        const stateRecord = await consumeOAuthState(String(state), adapter.platform);
        if (!stateRecord) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=Invalid+or+expired+OAuth+state`);
        }

        const tokens = await adapter.exchangeCode({
            code: String(code),
            codeVerifier: stateRecord.codeVerifier || null,
            redirectUri: stateRecord.redirectUri || null,
        });
        const accessToken = tokens.access_token;
        if (!accessToken) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=Provider+did+not+return+access+token`);
        }

        const profile = await adapter.getProfile(accessToken, tokens).catch(() => ({
            platformUserId: String(tokens.user_id || tokens.id || `${adapter.platform}-${stateRecord.userId}`),
            name: adapter.label,
            username: adapter.platform,
            profileImage: null,
            metadata: {},
        }));

        const connectingUser = await User.findById(stateRecord.userId).lean();
        const ownerId = connectingUser ? resolveWorkspaceOwnerId(connectingUser) : String(stateRecord.userId);
        const accountCheck = await checkConnectedAccountLimit(ownerId, {
            userId: stateRecord.userId,
            platform: adapter.platform,
            platformUserId: profile.platformUserId,
        });
        if (!accountCheck.allowed) {
            return res.redirect(`${frontendUrl}/dashboard/connect?error=${encodeURIComponent(accountCheck.message || "Connected account limit reached")}`);
        }

        const refreshToken = tokens.refresh_token || null;
        const expiresAt = tokens.expires_in ? new Date(Date.now() + Number(tokens.expires_in) * 1000) : null;

        await SocialAccount.findOneAndUpdate(
            { userId: stateRecord.userId, platform: adapter.platform, platformUserId: String(profile.platformUserId) },
            {
                $set: {
                    userId: stateRecord.userId,
                    workspaceOwnerId: ownerId,
                    platform: adapter.platform,
                    platformUserId: String(profile.platformUserId),
                    platformUsername: profile.username || profile.name,
                    username: profile.username || profile.name,
                    name: profile.name || adapter.label,
                    profileImage: profile.profileImage || null,
                    encryptedAccessToken: encrypt(accessToken),
                    encryptedRefreshToken: refreshToken ? encrypt(refreshToken) : null,
                    accessToken: null,
                    refreshToken: null,
                    tokenExpiresAt: expiresAt,
                    metadata: profile.metadata || {},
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
            resourceId: `${adapter.platform}:${profile.platformUserId}`,
            workspaceOwnerId: ownerId,
            metadata: { platform: adapter.platform },
        }).catch(() => {});

        if (stateRecord.isMobileFlow) {
            return res.redirect(`cortexai://auth/callback?platform=${adapter.platform}&connected=true`);
        }
        return res.redirect(`${frontendUrl}/dashboard/connect?connected=${adapter.platform}&name=${encodeURIComponent(profile.name || adapter.label)}`);
    } catch (err) {
        return res.redirect(`${frontendUrl}/dashboard/connect?error=${encodeURIComponent(err.message)}`);
    }
});

router.use(authMiddleware);

router.get("/:platform/status", authorizePermissions(PERMISSIONS.socialAccounts.read), async (req, res) => {
    const adapter = resolveExtAdapter(req, res);
    if (!adapter) return;
    await hydratePlatformSecretsFromDb(adapter.platform);
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const account = await SocialAccount.findOne({
        userId: { $in: [String(req.user._id), ownerId] },
        platform: adapter.platform,
        isConnected: true,
    }).select("-encryptedAccessToken -encryptedRefreshToken -accessToken -refreshToken").lean();

    res.json({
        success: true,
        platform: adapter.platform,
        label: adapter.label,
        authType: adapter.authType,
        configured: adapter.isConfigured(),
        statusCategory: adapter.getStatusCategory(),
        connected: Boolean(account),
        account: account || null,
    });
});

// Connect API-key / app-password / bot-token / webhook / instance platforms with live validation
router.post("/:platform/connect-credentials", authorizePermissions(PERMISSIONS.socialAccounts.connect), async (req, res) => {
    const adapter = resolveExtAdapter(req, res);
    if (!adapter) return;
    if (!(await assertConnectAllowed({ req, res, platform: adapter.platform, userId: req.user._id }))) return;
    try {
        await hydratePlatformSecretsFromDb(adapter.platform);
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const result = await adapter.connectWithCredentials(req.body || {});
        const accountCheck = await checkConnectedAccountLimit(ownerId, {
            userId: req.user._id,
            platform: adapter.platform,
            platformUserId: result.platformUserId,
        });
        if (!accountCheck.allowed) {
            return res.status(403).json({ success: false, code: "ACCOUNT_LIMIT_REACHED", message: accountCheck.message });
        }

        const account = await SocialAccount.findOneAndUpdate(
            { userId: String(req.user._id), platform: adapter.platform, platformUserId: String(result.platformUserId) },
            {
                $set: {
                    userId: String(req.user._id),
                    workspaceOwnerId: ownerId,
                    platform: adapter.platform,
                    platformUserId: String(result.platformUserId),
                    platformUsername: result.username || result.name,
                    name: result.name,
                    username: result.username,
                    profileImage: result.profileImage || null,
                    encryptedAccessToken: encrypt(result.accessToken),
                    encryptedRefreshToken: result.refreshToken ? encrypt(result.refreshToken) : null,
                    accessToken: null,
                    refreshToken: null,
                    metadata: result.metadata || {},
                    isConnected: true,
                    status: "active",
                    lastHealthStatus: "healthy",
                    lastHealthCheckAt: new Date(),
                },
            },
            { upsert: true, new: true }
        ).select("-encryptedAccessToken -encryptedRefreshToken -accessToken -refreshToken");

        await logAudit({
            action: "social.connect",
            resourceType: "social_account",
            resourceId: `${adapter.platform}:${result.platformUserId}`,
            workspaceOwnerId: ownerId,
            metadata: { platform: adapter.platform, authType: adapter.authType },
        }).catch(() => {});

        res.json({ success: true, platform: adapter.platform, account });
    } catch (err) {
        res.status(err.status || 400).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/:platform/analytics", authorizePermissions(PERMISSIONS.analytics.read), async (req, res) => {
    const adapter = resolveExtAdapter(req, res);
    if (!adapter) return;
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const account = await SocialAccount.findOne({
            userId: { $in: [String(req.user._id), ownerId] },
            platform: adapter.platform,
            isConnected: true,
        });
        if (!account) return res.status(404).json({ success: false, message: `${adapter.label} account not connected.` });
        const token = await adapter.ensureValidAccessToken(account);
        const analytics = await adapter.getAnalytics({ account, accessToken: token, externalPostId: req.query.externalPostId });
        res.json({ success: true, platform: adapter.platform, analytics });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.post(
    "/:platform/publish",
    authorizePermissions(PERMISSIONS.content.publish),
    verifyPlatformAccess((req) => req.params.platform),
    async (req, res) => {
        const adapter = resolveExtAdapter(req, res);
        if (!adapter) return;
        let reservation = null;
        try {
            const ownerId = resolveWorkspaceOwnerId(req.user);
            reservation = await reservePostCredit({
                workspaceOwnerId: ownerId,
                userId: req.user._id,
                platform: adapter.platform,
            });
            if (!reservation.allowed) {
                return res.status(402).json({
                    success: false,
                    code: "QUOTA_EXCEEDED",
                    message: `Publishing limit reached (${reservation.window}: ${reservation.used}/${reservation.limit}).`,
                });
            }
            const result = await publishPost({
                ...req.body,
                userId: req.user._id,
                workspaceOwnerId: ownerId,
                platform: adapter.platform,
                contentText: req.body.contentText || req.body.content || "",
            });
            await commitPostCredit(reservation.ledgerId);
            res.json({ success: true, platform: adapter.platform, result });
        } catch (err) {
            if (reservation?.ledgerId) await releasePostCredit(reservation.ledgerId, err.message).catch(() => {});
            res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
        }
    }
);

export default router;
