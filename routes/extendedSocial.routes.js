import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { verifyPlatformAccess, assertConnectAllowed } from "../middleware/platformAccess.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import { EXTENDED_ADAPTER_MAP } from "../integrations/extended.adapters.js";
import { createOAuthState, consumeOAuthState } from "../services/oauthState.service.js";
import { encrypt } from "../utils/encryption.js";
import SocialAccount from "../models/socialAccount.model.js";
import { publishPost } from "../services/posting.service.js";
import { consumeQuota } from "../services/quota.service.js";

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

// OAuth initiation (supports ?token= for browser popup redirect or Bearer header)
router.get("/:platform/connect", async (req, res) => {
    const adapter = resolveExtAdapter(req, res);
    if (!adapter) return;
    try {
        let userId = req.user?._id;
        if (!userId && req.query.token) {
            const jwt = await import("jsonwebtoken");
            const decoded = jwt.default.verify(String(req.query.token), process.env.JWT_SECRET);
            userId = decoded.id || decoded._id || decoded.userId;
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
        const state = await createOAuthState({ userId: String(userId), platform: adapter.platform });
        const url = adapter.getAuthUrl({ state });
        return res.redirect(url);
    } catch (err) {
        return res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/:platform/callback", async (req, res) => {
    const adapter = resolveExtAdapter(req, res);
    if (!adapter) return;
    const frontendUrl = process.env.FRONTEND_URL || "http://localhost:5173";
    try {
        const { code, state, error } = req.query;
        if (error) return res.redirect(`${frontendUrl}/dashboard/connect?error=${encodeURIComponent(String(error))}`);
        const stateRecord = await consumeOAuthState(String(state || ""), adapter.platform);
        if (!stateRecord) return res.redirect(`${frontendUrl}/dashboard/connect?error=invalid_state`);

        const tokens = await adapter.exchangeCode({ code: String(code || "") });
        const accessToken = tokens.access_token;
        const refreshToken = tokens.refresh_token || null;

        await SocialAccount.findOneAndUpdate(
            { userId: stateRecord.userId, platform: adapter.platform },
            {
                $set: {
                    userId: stateRecord.userId,
                    platform: adapter.platform,
                    platformUserId: String(tokens.user_id || tokens.id || `${adapter.platform}-${stateRecord.userId}`),
                    name: adapter.label,
                    encryptedAccessToken: encrypt(accessToken),
                    encryptedRefreshToken: refreshToken ? encrypt(refreshToken) : null,
                    accessToken: null,
                    refreshToken: null,
                    isConnected: true,
                    status: "active",
                    connectedAt: new Date(),
                },
            },
            { upsert: true, new: true }
        );
        return res.redirect(`${frontendUrl}/dashboard/connect?connected=${adapter.platform}`);
    } catch (err) {
        return res.redirect(`${frontendUrl}/dashboard/connect?error=${encodeURIComponent(err.message)}`);
    }
});

router.use(authMiddleware);

router.get("/:platform/status", authorizePermissions(PERMISSIONS.socialAccounts.read), async (req, res) => {
    const adapter = resolveExtAdapter(req, res);
    if (!adapter) return;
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

// Connect API-key / app-password / bot-token / webhook platforms
router.post("/:platform/connect-credentials", authorizePermissions(PERMISSIONS.socialAccounts.connect), async (req, res) => {
    const adapter = resolveExtAdapter(req, res);
    if (!adapter) return;
    if (!(await assertConnectAllowed({ req, res, platform: adapter.platform, userId: req.user._id }))) return;
    try {
        const result = await adapter.connectWithCredentials(req.body || {});
        const account = await SocialAccount.findOneAndUpdate(
            { userId: String(req.user._id), platform: adapter.platform, platformUserId: result.platformUserId },
            {
                $set: {
                    userId: String(req.user._id),
                    platform: adapter.platform,
                    platformUserId: result.platformUserId,
                    name: result.name,
                    username: result.username,
                    encryptedAccessToken: encrypt(result.accessToken),
                    encryptedRefreshToken: result.refreshToken ? encrypt(result.refreshToken) : null,
                    accessToken: null,
                    refreshToken: null,
                    metadata: result.metadata || {},
                    isConnected: true,
                    status: "active",
                    connectedAt: new Date(),
                },
            },
            { upsert: true, new: true }
        ).select("-encryptedAccessToken -encryptedRefreshToken -accessToken -refreshToken");

        res.json({ success: true, platform: adapter.platform, account });
    } catch (err) {
        res.status(err.status || 400).json({ success: false, code: err.code, message: err.message });
    }
});

router.post(
    "/:platform/publish",
    authorizePermissions(PERMISSIONS.content.publish),
    verifyPlatformAccess((req) => req.params.platform),
    async (req, res) => {
        const adapter = resolveExtAdapter(req, res);
        if (!adapter) return;
        try {
            const ownerId = resolveWorkspaceOwnerId(req.user);
            const quota = await consumeQuota(ownerId, "posts_published", 1, { platform: adapter.platform });
            if (!quota.allowed) {
                return res.status(402).json({
                    success: false,
                    code: "QUOTA_EXCEEDED",
                    message: `Publishing limit reached (${quota.used}/${quota.limit}).`,
                });
            }
            const result = await publishPost({
                ...req.body,
                userId: req.user._id,
                platform: adapter.platform,
                contentText: req.body.contentText || req.body.content || "",
            });
            res.json({ success: true, platform: adapter.platform, result });
        } catch (err) {
            res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
        }
    }
);

export default router;
