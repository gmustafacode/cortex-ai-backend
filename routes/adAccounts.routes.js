import express from "express";
import jwt from "jsonwebtoken";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import { assertConnectAllowed } from "../middleware/platformAccess.js";
import { getAdProvider, getAllAdProvidersSummary } from "../ads/providers/adProvider.registry.js";
import { resolveEncryptedSecret } from "../ads/providers/baseAdProvider.js";
import { hydrateAdProviderCredentialsFromDB } from "./superAdminAds.routes.js";
import AdvertisingConnection from "../models/advertisingConnection.model.js";
import AdvertisingAccount from "../models/advertisingAccount.model.js";
import PlatformConfiguration from "../models/platformConfiguration.model.js";
import User from "../models/user.model.js";
import { encrypt } from "../utils/encryption.js";
import { createOAuthState, consumeOAuthState, generatePKCE } from "../services/oauthState.service.js";
import { createNotification } from "../services/notification.service.js";
import { logAudit } from "../services/audit.service.js";

const router = express.Router();

// ─── Provider Catalog & Configuration Readiness ─────────────────────────────
router.get("/providers", authMiddleware, authorizePermissions(PERMISSIONS.ads.read), async (_req, res) => {
    try {
        await hydrateAdProviderCredentialsFromDB();
        const configs = await PlatformConfiguration.find({}).lean().catch(() => []);
        const cfgMap = new Map(configs.map((c) => [c.platform, c]));

        const providers = getAllAdProvidersSummary().map((p) => {
            const cfg = cfgMap.get(p.key);
            const isEnabled = cfg ? cfg.isEnabled !== false : true;
            const operationalStatus = cfg?.status || "ACTIVE";
            return {
                ...p,
                isEnabled,
                operationalStatus,
                allowNewConnections: isEnabled && operationalStatus !== "MAINTENANCE" && (cfg ? cfg.allowNewConnections !== false : true),
                maintenanceMessage: cfg?.maintenanceMessage || cfg?.pausedReason || null,
            };
        });

        res.json({ success: true, total: providers.length, providers });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ─── OAuth Initiation (Bearer header or short-lived ?token= for redirect) ───
router.get("/oauth/:provider/connect", async (req, res) => {
    await hydrateAdProviderCredentialsFromDB();
    const provider = getAdProvider(req.params.provider);
    if (!provider) {
        return res.status(404).json({ success: false, message: `Unsupported ad provider: ${req.params.provider}` });
    }

    try {
        let user = req.user || null;
        let userId = req.userId || req.user?._id || null;
        const rawToken = req.headers.authorization?.startsWith("Bearer ")
            ? req.headers.authorization.slice(7)
            : req.query?.token
                ? String(req.query.token)
                : null;

        if (!userId && rawToken) {
            try {
                const decoded = jwt.verify(rawToken, process.env.JWT_SECRET);
                userId = decoded?.id || decoded?._id || decoded?.userId || null;
            } catch {
                return res.status(401).json({ success: false, message: "Invalid session token." });
            }
        }
        if (!userId) return res.status(401).json({ success: false, message: "Authentication required." });

        if (!user) {
            user = await User.findById(userId).select("-password").lean();
            if (!user) return res.status(401).json({ success: false, message: "User not found." });
        }

        const ownerId = resolveWorkspaceOwnerId(user);
        if (!(await assertConnectAllowed({ req: { ...req, user }, res, platform: provider.key, userId }))) {
            return;
        }

        if (!provider.isConfigured()) {
            return res.status(503).json({
                success: false,
                code: "AD_PROVIDER_NOT_CONFIGURED",
                provider: provider.key,
                envVars: provider.envVars,
                approvalRequirements: provider.approvalRequirements,
                message: `${provider.label} OAuth credentials are not configured on this server (${provider.envVars.join(", ")}).`,
            });
        }

        const pkce = provider.usesPkce ? generatePKCE() : null;
        const redirectUri = provider.getRedirectUri();
        const state = await createOAuthState({
            provider: provider.key,
            userId: String(user._id),
            codeVerifier: pkce?.codeVerifier || null,
            redirectUri,
            isMobileFlow: req.query?.mobile === "1",
            metadata: { workspaceOwnerId: ownerId },
        });

        const authUrl = provider.getAuthUrl({
            state,
            codeChallenge: pkce?.codeChallenge || null,
            redirectUri,
        });

        if (req.query?.mode === "json") {
            return res.json({ success: true, provider: provider.key, authUrl });
        }
        return res.redirect(authUrl);
    } catch (err) {
        return res.status(err.status || 500).json({
            success: false,
            code: err.code || "OAUTH_INIT_ERROR",
            message: err.message,
        });
    }
});

// ─── OAuth Callback (Exchanges code -> discovers real Ad Accounts -> saves encrypted) ──
router.get("/oauth/:provider/callback", async (req, res) => {
    const provider = getAdProvider(req.params.provider);
    const frontendUrl = (process.env.FRONTEND_URL || "http://localhost:5173").replace(/\/$/, "");
    if (!provider) {
        return res.redirect(`${frontendUrl}/dashboard/ads/accounts?error=${encodeURIComponent("Unsupported advertising provider")}`);
    }

    try {
        const { code, state, error, error_description } = req.query;
        if (error) {
            return res.redirect(
                `${frontendUrl}/dashboard/ads/accounts?error=${encodeURIComponent(String(error_description || error))}`
            );
        }
        if (!code || !state) {
            return res.redirect(`${frontendUrl}/dashboard/ads/accounts?error=${encodeURIComponent("Missing authorization code or state")}`);
        }

        const stateRecord = await consumeOAuthState(String(state), provider.key);
        if (!stateRecord) {
            return res.redirect(`${frontendUrl}/dashboard/ads/accounts?error=${encodeURIComponent("Invalid or expired OAuth state")}`);
        }

        const workspaceOwnerId = String(stateRecord.metadata?.workspaceOwnerId || stateRecord.userId);
        const tokenSet = await provider.exchangeCode({
            code: String(code),
            codeVerifier: stateRecord.codeVerifier || null,
            redirectUri: stateRecord.redirectUri || provider.getRedirectUri(),
        });

        const discovered = await provider.discoverAccountsAndAssets({ accessToken: tokenSet.accessToken });
        const expiresAt = tokenSet.expiresIn ? new Date(Date.now() + Number(tokenSet.expiresIn) * 1000) : null;

        const connection = await AdvertisingConnection.findOneAndUpdate(
            {
                workspaceOwnerId,
                provider: provider.key,
                externalUserId: discovered.externalUserId,
            },
            {
                $set: {
                    workspaceOwnerId,
                    connectedByUserId: stateRecord.userId,
                    provider: provider.key,
                    externalUserId: discovered.externalUserId,
                    externalUserName: discovered.externalUserName,
                    externalEmail: discovered.externalEmail || null,
                    encryptedAccessToken: encrypt(tokenSet.accessToken),
                    encryptedRefreshToken: tokenSet.refreshToken ? encrypt(tokenSet.refreshToken) : null,
                    tokenExpiresAt: expiresAt,
                    grantedScopes: discovered.grantedScopes || tokenSet.grantedScopes || [],
                    missingScopes: discovered.missingScopes || [],
                    restrictions: [],
                    status: "active",
                    connectionHealth: discovered.missingScopes?.length ? "degraded" : "healthy",
                    lastHealthCheckAt: new Date(),
                    lastSyncedAt: new Date(),
                    lastError: null,
                    providerMetadata: discovered.providerMetadata || {},
                },
            },
            { upsert: true, new: true }
        );

        let upsertedCount = 0;
        for (const acc of discovered.accounts || []) {
            await AdvertisingAccount.findOneAndUpdate(
                {
                    workspaceOwnerId,
                    provider: provider.key,
                    externalAccountId: acc.externalAccountId,
                },
                {
                    $set: {
                        workspaceOwnerId,
                        connectionId: connection._id,
                        provider: provider.key,
                        externalAccountId: acc.externalAccountId,
                        accountName: acc.accountName,
                        currency: acc.currency || "USD",
                        timezone: acc.timezone || "UTC",
                        status: acc.status || "active",
                        isSandboxOrTest: Boolean(acc.isSandboxOrTest),
                        permissionsGranted: acc.permissionsGranted || [],
                        permissionsMissing: acc.permissionsMissing || [],
                        restrictions: acc.restrictions || [],
                        capabilities: provider.capabilities || {},
                        assets: acc.assets || {},
                        providerRawStatus: acc.providerRawStatus || null,
                        lastSyncedAt: new Date(),
                    },
                    $setOnInsert: { isSelected: true },
                },
                { upsert: true, new: true }
            );
            upsertedCount++;
        }

        await createNotification({
            userId: stateRecord.userId,
            workspaceOwnerId,
            type: "oauth_event",
            title: `${provider.label} Connected`,
            message: `Authorized as ${discovered.externalUserName}. Synced ${upsertedCount} ad account(s).`,
            severity: "success",
            link: "/dashboard/ads/accounts",
            metadata: { provider: provider.key, discoveredAccounts: upsertedCount },
        });

        await logAudit({
            actor: { _id: stateRecord.userId, workspace: { owner: workspaceOwnerId } },
            workspaceOwnerId,
            action: "ads.connection.oauth_connected",
            resourceType: "AdvertisingConnection",
            resourceId: String(connection._id),
            metadata: { provider: provider.key, discoveredAccounts: upsertedCount },
        });

        return res.redirect(
            `${frontendUrl}/dashboard/ads/accounts?connected=${encodeURIComponent(provider.key)}&accounts=${upsertedCount}`
        );
    } catch (err) {
        return res.redirect(`${frontendUrl}/dashboard/ads/accounts?error=${encodeURIComponent(err.message || "OAuth failed")}`);
    }
});

// ─── Authenticated Workspace Endpoints ──────────────────────────────────────
router.use(authMiddleware);

router.get("/accounts", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const filter = { workspaceOwnerId: ownerId };
        if (req.query.provider && req.query.provider !== "all") {
            filter.provider = String(req.query.provider).toLowerCase();
        }
        if (req.query.selectedOnly === "true") {
            filter.isSelected = true;
            filter.status = { $ne: "disconnected" };
        }

        const [connections, accounts] = await Promise.all([
            AdvertisingConnection.find({ workspaceOwnerId: ownerId })
                .select("-encryptedAccessToken -encryptedRefreshToken")
                .sort({ updatedAt: -1 })
                .lean(),
            AdvertisingAccount.find(filter).sort({ provider: 1, accountName: 1 }).lean(),
        ]);

        const connMap = new Map(connections.map((c) => [String(c._id), c]));
        const enrichedAccounts = accounts.map((a) => ({
            ...a,
            connectionHealth: connMap.get(String(a.connectionId))?.connectionHealth || "unknown",
            connectionStatus: connMap.get(String(a.connectionId))?.status || "active",
            externalUserName: connMap.get(String(a.connectionId))?.externalUserName || null,
        }));

        res.json({ success: true, connections, accounts: enrichedAccounts });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Refresh token + re-sync authorized accounts & health
router.post("/connections/:id/refresh", authorizePermissions(PERMISSIONS.ads.connect), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const conn = await AdvertisingConnection.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!conn) return res.status(404).json({ success: false, message: "Advertising connection not found." });
        if (conn.status === "disconnected") {
            return res.status(400).json({ success: false, message: "Connection is disconnected. Reconnect via OAuth." });
        }

        const provider = getAdProvider(conn.provider);
        if (!provider) return res.status(404).json({ success: false, message: "Unsupported provider." });

        let accessToken = resolveEncryptedSecret(conn.encryptedAccessToken);
        const refreshToken = resolveEncryptedSecret(conn.encryptedRefreshToken);

        const isNearExpiry = conn.tokenExpiresAt && new Date(conn.tokenExpiresAt).getTime() - Date.now() < 5 * 60 * 1000;
        if ((!accessToken || isNearExpiry) && refreshToken && typeof provider.refreshAccessToken === "function") {
            const refreshed = await provider.refreshAccessToken({ refreshToken });
            accessToken = refreshed.accessToken;
            conn.encryptedAccessToken = encrypt(accessToken);
            if (refreshed.expiresIn) {
                conn.tokenExpiresAt = new Date(Date.now() + Number(refreshed.expiresIn) * 1000);
            }
        }

        if (!accessToken) {
            conn.status = "expired";
            conn.connectionHealth = "expired";
            conn.lastHealthCheckAt = new Date();
            conn.lastError = "Access token missing or expired. Reauthorization required.";
            await conn.save();
            return res.status(401).json({ success: false, code: "AUTH_EXPIRED", message: conn.lastError });
        }

        const discovered = await provider.discoverAccountsAndAssets({ accessToken });
        conn.status = "active";
        conn.connectionHealth = discovered.missingScopes?.length ? "degraded" : "healthy";
        conn.grantedScopes = discovered.grantedScopes || conn.grantedScopes;
        conn.missingScopes = discovered.missingScopes || [];
        conn.lastHealthCheckAt = new Date();
        conn.lastSyncedAt = new Date();
        conn.lastError = null;
        conn.providerMetadata = discovered.providerMetadata || conn.providerMetadata;
        await conn.save();

        for (const acc of discovered.accounts || []) {
            await AdvertisingAccount.findOneAndUpdate(
                { workspaceOwnerId: ownerId, provider: conn.provider, externalAccountId: acc.externalAccountId },
                {
                    $set: {
                        connectionId: conn._id,
                        accountName: acc.accountName,
                        currency: acc.currency || "USD",
                        timezone: acc.timezone || "UTC",
                        status: acc.status || "active",
                        isSandboxOrTest: Boolean(acc.isSandboxOrTest),
                        permissionsGranted: acc.permissionsGranted || [],
                        permissionsMissing: acc.permissionsMissing || [],
                        restrictions: acc.restrictions || [],
                        capabilities: provider.capabilities || {},
                        assets: acc.assets || {},
                        providerRawStatus: acc.providerRawStatus || null,
                        lastSyncedAt: new Date(),
                    },
                },
                { upsert: true }
            );
        }

        await logAudit({
            req,
            action: "ads.connection.refreshed",
            resourceType: "AdvertisingConnection",
            resourceId: String(conn._id),
            metadata: { provider: conn.provider, health: conn.connectionHealth },
        });

        res.json({
            success: true,
            connectionHealth: conn.connectionHealth,
            syncedAccounts: discovered.accounts?.length || 0,
        });
    } catch (err) {
        res.status(err.status || 500).json({
            success: false,
            code: err.code || "REFRESH_FAILED",
            message: err.message,
        });
    }
});

// Select / deselect Ad Account or update default asset IDs (Page, Pixel, YT channel)
router.patch("/accounts/:id/select", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const account = await AdvertisingAccount.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!account) return res.status(404).json({ success: false, message: "Advertising account not found." });

        if (typeof req.body?.isSelected === "boolean") {
            account.isSelected = req.body.isSelected;
        }
        if (req.body?.selectedAssets && typeof req.body.selectedAssets === "object") {
            for (const key of [
                "defaultPageId",
                "defaultInstagramActorId",
                "defaultPixelId",
                "defaultYouTubeChannelId",
                "defaultOrganizationUrn",
            ]) {
                if (req.body.selectedAssets[key] !== undefined) {
                    account.selectedAssets[key] = req.body.selectedAssets[key] ? String(req.body.selectedAssets[key]) : null;
                }
            }
        }
        await account.save();

        await logAudit({
            req,
            action: "ads.account.selection_updated",
            resourceType: "AdvertisingAccount",
            resourceId: String(account._id),
            metadata: { isSelected: account.isSelected },
        });

        res.json({ success: true, account });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Disconnect OAuth connection cleanly (clears encrypted tokens, keeps campaign audit references intact)
router.delete("/connections/:id", authorizePermissions(PERMISSIONS.ads.disconnect), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const conn = await AdvertisingConnection.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!conn) return res.status(404).json({ success: false, message: "Advertising connection not found." });

        conn.encryptedAccessToken = null;
        conn.encryptedRefreshToken = null;
        conn.status = "disconnected";
        conn.connectionHealth = "revoked";
        conn.lastHealthCheckAt = new Date();
        await conn.save();

        await AdvertisingAccount.updateMany(
            { connectionId: conn._id, workspaceOwnerId: ownerId },
            { $set: { status: "disconnected", isSelected: false } }
        );

        await createNotification({
            userId: req.user._id,
            workspaceOwnerId: ownerId,
            type: "account_disconnected",
            title: `${conn.provider} Disconnected`,
            message: `Advertising connection ${conn.externalUserName || conn.externalUserId} has been disconnected and tokens cleared.`,
            severity: "warning",
            link: "/dashboard/ads/accounts",
        });

        await logAudit({
            req,
            action: "ads.connection.disconnected",
            resourceType: "AdvertisingConnection",
            resourceId: String(conn._id),
            metadata: { provider: conn.provider },
        });

        res.json({ success: true, disconnectedId: req.params.id });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
