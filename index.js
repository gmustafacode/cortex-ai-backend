import "dotenv/config";
import express from "express";
import cors from "cors";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import connectDB from "./config/db.js";
import { envConfig, validateStartupEnv } from "./config/env.js";
import { securityHeaders, mongoSanitize, createRateLimiter } from "./middleware/security.js";
import { startScheduler } from "./services/scheduler.service.js";
import User from "./models/user.model.js";
import Workspace from "./models/workspace.model.js";
import { ensurePlatformConfigs } from "./controllers/platform.controller.js";
import { UNIVERSAL_PLATFORM_IDS } from "./utils/platformCatalog.js";
import { getConfiguredProviders, ensureAiCatalogSeeded } from "./services/aiProvider.service.js";
import aiAdminRoutes from "./routes/aiAdmin.routes.js";

// Core Feature Routes
import authRoutes from "./routes/auth.routes.js";
import oauthRoutes from "./routes/oauth.routes.js";
import aiRoutes from "./routes/ai.routes.js";
import postRoutes from "./routes/post.routes.js";
import socialRoutes from "./routes/social.routes.js";
import calendarRoutes from "./routes/calendar.routes.js";
import analyticsRoutes from "./routes/analytics.routes.js";
import preferenceRoutes from "./routes/preference.routes.js";
import userRoutes from "./routes/user.routes.js";
import webhookRoutes from "./routes/webhook.routes.js";
import rbacRoutes from "./routes/rbac.routes.js";
import teamRoutes from "./routes/team.routes.js";
import platformRoutes from "./routes/platform.routes.js";
import workspaceRoutes from "./routes/workspace.routes.js";
import businessRoutes from "./routes/business.routes.js";
import mediaRoutes from "./routes/media.routes.js";
import mediaLibraryRoutes from "./routes/mediaLibrary.routes.js";
import uploadRoutes from "./routes/upload.routes.js";
import templateRoutes from "./routes/template.routes.js";
import campaignRoutes from "./routes/campaign.routes.js";
import inboxRoutes from "./routes/inbox.routes.js";
import notificationRoutes from "./routes/notification.routes.js";
import billingRoutes from "./routes/billing.routes.js";
import adminRoutes from "./routes/admin.routes.js";
import bioRoutes from "./routes/bio.routes.js";
import competitorRoutes from "./routes/competitor.routes.js";
import reviewRoutes from "./routes/review.routes.js";

// 7 Social Platform Adapters
import linkedinRoutes from "./routes/linkedin.routes.js";
import xRoutes from "./routes/x.routes.js";
import facebookRoutes from "./routes/facebook.routes.js";
import instagramRoutes from "./routes/instagram.routes.js";
import youtubeRoutes from "./routes/youtube.routes.js";
import tiktokRoutes from "./routes/tiktok.routes.js";
import threadsRoutes from "./routes/threads.routes.js";
import extendedSocialRoutes from "./routes/extendedSocial.routes.js";
import setsRoutes from "./routes/sets.routes.js";
import autopostRoutes from "./routes/autopost.routes.js";
import announcementsRoutes from "./routes/announcements.routes.js";
import developerRoutes from "./routes/developer.routes.js";
import plugsRoutes from "./routes/plugs.routes.js";
import channelRulesRoutes from "./routes/channelRules.routes.js";
import superAdminAuthRoutes from "./routes/superAdminAuth.routes.js";
import platformAccessRoutes from "./routes/platformAccess.routes.js";
import adminPlatformAccessRoutes from "./routes/adminPlatformAccess.routes.js";
import adminConversationsRoutes from "./routes/adminConversations.routes.js";
import superAdminConversationsRoutes from "./routes/superAdminConversations.routes.js";
import adAccountsRoutes from "./routes/adAccounts.routes.js";
import adsManagerRoutes from "./routes/adsManager.routes.js";
import metaAdsRoutes from "./routes/metaAds.routes.js";
import googleAdsRoutes from "./routes/googleAds.routes.js";
import tiktokAdsRoutes from "./routes/tiktokAds.routes.js";
import linkedinAdsRoutes from "./routes/linkedinAds.routes.js";
import xAdsRoutes from "./routes/xAds.routes.js";
import pinterestAdsRoutes from "./routes/pinterestAds.routes.js";
import snapchatAdsRoutes from "./routes/snapchatAds.routes.js";
import microsoftAdsRoutes from "./routes/microsoftAds.routes.js";
import redditAdsRoutes from "./routes/redditAds.routes.js";
import adsSuiteRoutes from "./routes/adsSuite.routes.js";
import adsIntelligenceRoutes from "./routes/adsIntelligence.routes.js";
import superAdminAdsRoutes, { hydrateAdProviderCredentialsFromDB } from "./routes/superAdminAds.routes.js";

const bootstrapSuperAdmin = async () => {
    try {
        const superAdminEmail = process.env.SUPER_ADMIN_EMAIL?.trim().toLowerCase();
        const superAdminPassword = process.env.SUPER_ADMIN_PASSWORD;
        if (!superAdminEmail || !superAdminPassword) return;

        const existingAdmin = await User.findOne({ role: "SUPER_ADMIN" });
        if (existingAdmin) return;

        const hashedPassword = await bcrypt.hash(superAdminPassword, 12);
        const superAdmin = await User.create({
            email: superAdminEmail,
            password: hashedPassword,
            role: "SUPER_ADMIN",
            name: "Super Administrator",
            workspace: { owner: "self", name: "Cortex AI Platform Admin" },
            providers: [{ provider: "email", providerId: superAdminEmail }],
            status: "active",
        });
        await User.findByIdAndUpdate(superAdmin._id, { $set: { "workspace.owner": superAdmin._id.toString() } });
        await Workspace.findOneAndUpdate(
            { ownerId: superAdmin._id },
            { $setOnInsert: { ownerId: superAdmin._id, name: "Cortex AI Platform Admin", plan: "enterprise" } },
            { upsert: true }
        );
        console.log("[Bootstrap] SUPER_ADMIN created:", superAdmin.email);
    } catch (error) {
        console.error("[Bootstrap] SUPER_ADMIN error:", error.message);
    }
};

let initPromise = null;
const ensureServerlessInit = async () => {
    if (mongoose.connection.readyState === 1 && initPromise) {
        return initPromise;
    }
    if (!initPromise) {
        initPromise = (async () => {
            await connectDB();
            await bootstrapSuperAdmin();
            await ensurePlatformConfigs();
            await hydrateAdProviderCredentialsFromDB().catch(() => {});
            await ensureAiCatalogSeeded().catch(() => {});
        })().catch((err) => {
            initPromise = null;
            throw err;
        });
    }
    return initPromise;
};

export function createApp() {
    const app = express();
    app.disable("x-powered-by");

    app.use(securityHeaders);

    // Explicit origin allowlist CORS (no wildcard origin reflection with credentials)
    const allowedOrigins = envConfig.allowedOrigins;
    app.use(cors({
        origin: (origin, callback) => {
            if (!origin) return callback(null, true); // Allow mobile apps / curl / server-to-server
            if (allowedOrigins.includes(origin) || !envConfig.isProd) {
                return callback(null, true);
            }
            return callback(new Error(`Origin ${origin} not allowed by CORS`));
        },
        credentials: true,
    }));

    // Preserve raw body for Stripe/Paddle/Safepay webhook HMAC verification while parsing JSON everywhere else
    const jsonParser = express.json({ limit: "10mb" });
    app.use((req, res, next) => {
        if (req.originalUrl.startsWith("/api/billing/webhook")) return next();
        return jsonParser(req, res, next);
    });
    app.use(express.urlencoded({ extended: true, limit: "10mb" }));
    app.use(mongoSanitize);

    // Lazy DB connection on Vercel serverless invocations (avoids FUNCTION_INVOCATION_FAILED)
    if (process.env.VERCEL) {
        app.use("/api", async (req, res, next) => {
            try {
                await ensureServerlessInit();
                next();
            } catch (err) {
                console.error("[Serverless DB Init Error]:", err.message);
                if (req.path === "/health") return next();
                return res.status(503).json({
                    success: false,
                    code: "DB_UNAVAILABLE",
                    message: "Database connection failed. Check MONGO_URI and network access.",
                });
            }
        });
    }

    // Rate limiting
    app.use("/api/auth/login", createRateLimiter({ windowMs: 15 * 60_000, max: 30, keyPrefix: "auth_login" }));
    app.use("/api/auth/register", createRateLimiter({ windowMs: 15 * 60_000, max: 20, keyPrefix: "auth_reg" }));
    app.use("/api/ai", createRateLimiter({ windowMs: 60_000, max: 40, keyPrefix: "ai" }));
    app.use("/api", createRateLimiter({ windowMs: 60_000, max: 300, keyPrefix: "api" }));

    // Health checks
    app.get("/", (_req, res) => {
        res.json({
            name: "Cortex AI API",
            status: "healthy",
            database: "MongoDB",
            platformCount: UNIVERSAL_PLATFORM_IDS.length,
            platforms: UNIVERSAL_PLATFORM_IDS,
        });
    });

    app.get("/api/health", (_req, res) => {
        const databaseReady = mongoose.connection.readyState === 1;
        res.status(databaseReady ? 200 : 503).json({
            name: "Cortex AI",
            status: databaseReady ? "healthy" : "degraded",
            database: databaseReady ? "connected" : "disconnected",
            aiProviders: getConfiguredProviders(),
            uptimeSeconds: Math.round(process.uptime()),
        });
    });

    // Core API routes
    app.use("/api/auth", authRoutes);
    app.use("/api/auth", oauthRoutes);
    app.use("/api/ai", aiRoutes);
    app.use("/api/posts", postRoutes);
    app.use("/api/social", socialRoutes);
    app.use("/api/calendar", calendarRoutes);
    app.use("/api/analytics", analyticsRoutes);
    app.use("/api/preferences", preferenceRoutes);
    app.use("/api/media", mediaRoutes);
    app.use("/api/uploads", uploadRoutes);
    app.use("/api/media-library", mediaLibraryRoutes);
    app.use("/api/workspace", workspaceRoutes);
    app.use("/api/businesses", businessRoutes);
    app.use("/api/templates", templateRoutes);
    app.use("/api/campaigns", campaignRoutes);
    app.use("/api/inbox", inboxRoutes);
    app.use("/api/notifications", notificationRoutes);
    app.use("/api/billing", billingRoutes);
    app.use("/api/bio", bioRoutes);
    app.use("/api/competitors", competitorRoutes);
    app.use("/api/review", reviewRoutes);
    app.use("/api/user", userRoutes);
    app.use("/api/users", userRoutes);
    app.use("/api/webhooks", webhookRoutes);
    app.use("/api/rbac", rbacRoutes);
    app.use("/api/team", teamRoutes);
    app.use("/api/platform", platformRoutes);
    app.use("/api/admin/platforms", platformRoutes);
    app.use("/api/admin", adminRoutes);
    app.use("/api/super-admin/auth", superAdminAuthRoutes);
    app.use("/api/super-admin/platforms", platformRoutes);
    app.use("/api/super-admin/platform-access", adminPlatformAccessRoutes);
    app.use("/api/admin/platform-access", adminPlatformAccessRoutes);
    app.use("/api/super-admin/conversations", superAdminConversationsRoutes);
    app.use("/api/admin/conversations", superAdminConversationsRoutes);
    app.use("/api/admin-conversations", adminConversationsRoutes);
    app.use("/api/platform-access", platformAccessRoutes);
    app.use("/api/ads/meta", metaAdsRoutes);
    app.use("/api/ads/google", googleAdsRoutes);
    app.use("/api/ads/tiktok", tiktokAdsRoutes);
    app.use("/api/ads/linkedin", linkedinAdsRoutes);
    app.use("/api/ads/x", xAdsRoutes);
    app.use("/api/ads/pinterest", pinterestAdsRoutes);
    app.use("/api/ads/snapchat", snapchatAdsRoutes);
    app.use("/api/ads/microsoft", microsoftAdsRoutes);
    app.use("/api/ads/reddit", redditAdsRoutes);
    app.use("/api/ads/suite", adsSuiteRoutes);
    app.use("/api/ads", adsIntelligenceRoutes);
    app.use("/api/ads", adAccountsRoutes);
    app.use("/api/ads", adsManagerRoutes);
    app.use("/api/super-admin/ads", superAdminAdsRoutes);
    app.use("/api/super-admin/ai", aiAdminRoutes);
    app.use("/api/super-admin", adminRoutes);

    // 7 Social Platform Adapter Routes
    app.use("/api/social/linkedin", linkedinRoutes);
    app.use("/api/social/x", xRoutes);
    app.use("/api/social/facebook", facebookRoutes);
    app.use("/api/social/instagram", instagramRoutes);
    app.use("/api/social/youtube", youtubeRoutes);
    app.use("/api/social/tiktok", tiktokRoutes);
    app.use("/api/social/threads", threadsRoutes);
    app.use("/api/social/ext", extendedSocialRoutes);
    app.use("/api/content-tools", setsRoutes);
    app.use("/api/autopost", autopostRoutes);
    app.use("/api/announcements", announcementsRoutes);
    app.use("/api/developer", developerRoutes);
    app.use("/api/plugs", plugsRoutes);
    app.use("/api/channel-rules", channelRulesRoutes);

    // 404 handler
    app.use("/api/*", (_req, res) => {
        res.status(404).json({ success: false, code: "NOT_FOUND", message: "API endpoint not found." });
    });

    // Global error handler (never leaks secrets or stack traces in prod)
    app.use((err, _req, res, _next) => {
        const status = err.status || err.statusCode || 500;
        if (status >= 500) console.error("[Unhandled Error]:", err.message);
        res.status(status).json({
            success: false,
            code: err.code || "INTERNAL_ERROR",
            message: envConfig.isProd && status >= 500 ? "Internal Server Error" : (err.message || "Internal Server Error"),
        });
    });

    return app;
}

const app = createApp();
export default app;

const startServer = async () => {
    const check = validateStartupEnv();
    for (const w of check.warnings) console.warn("[Env Warning]:", w);
    if (!check.ok) {
        console.error("[Env Fatal]:", check.errors.join("; "));
        process.exit(1);
    }

    await connectDB();
    await bootstrapSuperAdmin();
    await ensurePlatformConfigs();
    await hydrateAdProviderCredentialsFromDB().catch(() => {});
    await ensureAiCatalogSeeded().catch(() => {});
    startScheduler();

    const port = envConfig.port;
    app.listen(port, "0.0.0.0", () => {
        console.log(`[Cortex AI] Backend listening on http://0.0.0.0:${port}`);
    });
};

// Only start HTTP listener when executed directly outside Vercel serverless
if (!process.env.VERCEL && process.argv[1] && process.argv[1].endsWith("index.js")) {
    startServer().catch((err) => {
        console.error("[Startup Fatal]:", err.message);
        process.exit(1);
    });
}
