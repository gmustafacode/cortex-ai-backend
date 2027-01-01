import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import axios from "axios";

import SocialAccount from "../models/socialAccount.model.js";
import PlatformConfiguration from "../models/platformConfiguration.model.js";
import Subscription from "../models/subscription.model.js";
import {
    getAllPlatformCapabilities,
    getUniversalPlatformRegistry,
    getAdapter,
    UNIVERSAL_PLATFORM_IDS,
    setDynamicPlatformCredentials,
} from "../integrations/registry.js";
import { EXTENDED_ADAPTER_SPECS } from "../integrations/extended.adapters.js";
import {
    PLATFORM_CATALOG,
    PLATFORM_CAPABILITY_MATRIX,
    validateFormatCompatibility,
    validatePlatformPostPayload,
    buildCanonicalPayload,
    buildPlatformPostUrl,
    getComposerSchemaForPlatform,
} from "../utils/platformCatalog.js";
import {
    generateMultiPlatformPackage,
    evaluateVariantQuality,
} from "../services/aiOrchestrator.service.js";
import { isPlatformAllowedForWorkspace } from "../services/quota.service.js";

const repoRoot = path.resolve(import.meta.dirname, "..", "..");
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), "utf8");

test("Discovery & Models: All 32 platforms are registered without 5/7-platform MongoDB enum lock", () => {
    const all = getAllPlatformCapabilities();
    assert.equal(all.length, 32);
    assert.equal(getUniversalPlatformRegistry().length, 32);
    assert.equal(UNIVERSAL_PLATFORM_IDS.length, 32);
    assert.equal(Object.keys(PLATFORM_CATALOG).length, 32);
    assert.equal(Object.keys(PLATFORM_CAPABILITY_MATRIX).length, 32);

    // SocialAccount model must accept extended platforms (no enum lock)
    const platPath = SocialAccount.schema.path("platform");
    assert.equal(platPath.enumValues.length, 0, "SocialAccount.platform must not be restricted to 7 platforms");

    // PlatformConfiguration must support encrypted developer secrets & test diagnostics
    assert.ok(PlatformConfiguration.schema.path("encryptedCredentials"));
    assert.ok(PlatformConfiguration.schema.path("credentialHints"));
    assert.ok(PlatformConfiguration.schema.path("lastTestedAt"));

    // Every platform exposes normalized capability + composer schema metadata
    for (const item of all) {
        assert.ok(item.platform);
        assert.ok(item.label);
        assert.ok(item.composerSchema, `Missing composerSchema for ${item.platform}`);
        assert.ok(Array.isArray(item.composerSchema.formats), `Missing formats array for ${item.platform}`);
    }
});

test("Adapters & OAuth: Every extended adapter initializes cleanly, builds OAuth/PKCE URLs, verifies credentials, and flags unsupported APIs", async () => {
    assert.equal(EXTENDED_ADAPTER_SPECS.length, 25);

    // Check Kick PKCE OAuth2 URL generation via dynamic Super Admin credential injection
    setDynamicPlatformCredentials("kick", { KICK_CLIENT_ID: "kick_test_id", KICK_CLIENT_SECRET: "kick_test_sec" });
    const kick = getAdapter("kick");
    assert.equal(kick.isConfigured(), true);
    const kickAuthUrl = kick.getAuthUrl({ state: "st1", codeChallenge: "ch123", redirectUri: "https://example.com/cb" });
    assert.match(kickAuthUrl, /^https:\/\/id\.kick\.com\/oauth\/authorize\?/);
    assert.match(kickAuthUrl, /code_challenge=ch123/);
    assert.match(kickAuthUrl, /code_challenge_method=S256/);

    // Check Reddit Basic Auth OAuth2 & validation
    setDynamicPlatformCredentials("reddit", { REDDIT_CLIENT_ID: "rd_id", REDDIT_CLIENT_SECRET: "rd_sec" });
    const reddit = getAdapter("reddit");
    const rdUrl = reddit.getAuthUrl({ state: "st2" });
    assert.match(rdUrl, /duration=permanent/);
    await assert.rejects(
        () => reddit.publishPost({ post: { title: "Hello", contentText: "World" }, accessToken: "tok" }),
        (err) => err.code === "SUBREDDIT_REQUIRED"
    );

    // Check unsupported platforms refuse fake publishing honestly
    for (const unsupported of ["skool", "nostr", "whop", "mewe"]) {
        const adapter = getAdapter(unsupported);
        assert.ok(adapter, `Missing adapter for ${unsupported}`);
        await assert.rejects(
            () => adapter.publishPost({ account: { platformUserId: "u1" }, post: { contentText: "Test" }, accessToken: "tok" }),
            (err) => ["UNSUPPORTED_CAPABILITY", "AWAITING_APPROVAL"].includes(err.code)
        );
        const analytics = await adapter.getAnalytics({ account: {}, accessToken: "tok" });
        assert.equal(analytics.supported, false);
    }

    // Mocked live credential verification & publish test across Medium, Dev.to, Hashnode, Discord, Telegram, Bluesky
    const origGet = axios.get;
    const origPost = axios.post;
    axios.get = async (url) => {
        if (url.includes("discord.com/api/webhooks")) return { data: { id: "wh1", name: "Announcements", channel_id: "ch1", guild_id: "g1" } };
        if (url.includes("api.telegram.org") && url.includes("getMe")) return { data: { ok: true, result: { first_name: "CortexBot", username: "cortex_bot" } } };
        if (url.includes("api.telegram.org") && url.includes("getChat")) return { data: { ok: true, result: { id: -1001, title: "Tech News", username: "technews" } } };
        if (url.includes("api.medium.com/v1/me")) return { data: { data: { id: "med1", username: "alice", name: "Alice" } } };
        if (url.includes("dev.to/api/users/me")) return { data: { id: 42, username: "alice_dev", name: "Alice Dev" } };
        return { data: {} };
    };
    axios.post = async (url, body) => {
        if (url.includes("com.atproto.server.createSession")) return { data: { did: "did:plc:123", handle: "alice.bsky.social", accessJwt: "ajwt", refreshJwt: "rjwt" } };
        if (url.includes("api.telegram.org")) return { data: { ok: true, result: { message_id: 999 } } };
        if (url.includes("dev.to/api/articles")) return { data: { id: 777, url: "https://dev.to/alice/post" } };
        if (url.includes("gql.hashnode.com")) return { data: { data: { me: { id: "hn1", username: "alice", name: "Alice", publications: { edges: [{ node: { id: "pub1", title: "Eng Blog" } }] } }, publishPost: { post: { id: "p1", url: "https://alice.hashnode.dev/p1" } } } } };
        if (url.includes("oauth.reddit.com/api/submit")) return { data: { json: { errors: [], data: { id: "t3_xyz", url: "https://reddit.com/r/SaaS/comments/xyz" } } } };
        return { data: { id: "ok" } };
    };

    try {
        const dcConn = await getAdapter("discord").connectWithCredentials({ webhookUrl: "https://discord.com/api/webhooks/123456/abcdef_tok" });
        assert.equal(dcConn.platformUserId, "wh1");

        const tgConn = await getAdapter("telegram").connectWithCredentials({ botToken: "123:abc", chatId: "@technews" });
        assert.equal(tgConn.username, "technews");
        const tgPub = await getAdapter("telegram").publishPost({ account: { platformUserId: "-1001", metadata: { chatId: "@technews" } }, post: { contentText: "Hello Telegram" }, accessToken: "123:abc" });
        assert.equal(tgPub.id, "999");

        const medConn = await getAdapter("medium").connectWithCredentials({ apiKey: "med-secret" });
        assert.equal(medConn.platformUserId, "med1");

        const devConn = await getAdapter("devto").connectWithCredentials({ apiKey: "dev-secret" });
        assert.equal(devConn.platformUserId, "42");
        const devPub = await getAdapter("devto").publishPost({ account: { platformUserId: "42" }, post: { title: "Hello Dev.to", contentText: "Body", tags: ["node", "saas"] }, accessToken: "dev-secret" });
        assert.equal(devPub.url, "https://dev.to/alice/post");

        const hnConn = await getAdapter("hashnode").connectWithCredentials({ apiKey: "hn-secret" });
        assert.equal(hnConn.metadata.publicationId, "pub1");

        const bsConn = await getAdapter("bluesky").connectWithCredentials({ identifier: "alice.bsky.social", appPassword: "abcd-efgh" });
        assert.equal(bsConn.platformUserId, "did:plc:123");

        const rdPub = await getAdapter("reddit").publishPost({ account: {}, post: { targetId: "r/SaaS", title: "Launch update", contentText: "Built universal publishing" }, accessToken: "rd-tok" });
        assert.equal(rdPub.id, "t3_xyz");
    } finally {
        axios.get = origGet;
        axios.post = origPost;
    }
});

test("Universal AI Orchestrator generates platform-specific variants for Core 5, Extended subset, AND ALL 32 platforms simultaneously", async () => {
    let routedBatches = 0;

    // 1. Extended platform subset (Reddit + Pinterest + Bluesky + Dev.to + LinkedIn + YouTube)
    const mixedPkg = await generateMultiPlatformPackage({
        masterContent: "Cortex AI now supports 32 social and publishing destinations from one unified composer.",
        platforms: ["youtube", "linkedin", "reddit", "pinterest", "bluesky", "devto"],
        keywords: ["Cortex AI", "multi-platform"],
        _routeFn: async ({ messages }) => {
            routedBatches++;
            const sys = messages[0].content;
            assert.match(sys, /reddit/);
            assert.match(sys, /pinterest/);
            assert.match(sys, /devto/);
            return {
                providerId: "groq",
                modelUsed: "llama-3.3-70b-versatile",
                fallbackUsed: false,
                attempts: [{ providerId: "groq", status: "success", latencyMs: 50 }],
                parsed: {
                    analysis: { coreAngle: "Universal publishing", searchIntent: "cross-platform workflow" },
                    variants: {
                        youtube: { title: "Publish to 32 Platforms with Cortex AI", description: "Complete demo of Cortex AI multi-platform studio.", tags: ["cortex ai"], keywords: ["Cortex AI"], hashtags: ["#CortexAI"], cta: "Subscribe" },
                        linkedin: { openingHook: "Managing 32 channels shouldn't require 32 logins.", text: "Cortex AI now unifies social, blog, and community publishing with approval safety.", hashtags: ["#MarTech", "#Automation"], cta: "Share your stack below" },
                        reddit: { openingHook: "We rebuilt our scheduler", title: "How we unified 32 social & blog publishing APIs into one workflow", text: "Sharing technical architecture details of our Cortex AI multi-platform engine.", cta: "Would love engineering feedback!" },
                        pinterest: { title: "Universal Social Media & Blog Scheduler Checklist", text: "Organize pins, reels, articles, and posts from Cortex AI.", hashtags: ["#SocialMediaTips", "#Productivity"], cta: "Save this guide" },
                        bluesky: { text: "Draft once in Cortex AI, adapt SEO per destination across 32 platforms.", hashtags: ["#CortexAI", "#BuildInPublic"], cta: "Check it out" },
                        devto: { title: "Designing a 32-Adapter Social & Publishing Registry in Node.js", text: "## Architecture\nHow Cortex AI separates capability schemas from OAuth adapters.", tags: ["node", "architecture", "saas"], cta: "Read full breakdown" },
                    },
                },
            };
        },
    });
    assert.equal(routedBatches, 1);
    assert.deepEqual(mixedPkg.platforms, ["youtube", "linkedin", "reddit", "pinterest", "bluesky", "devto"]);
    assert.equal(mixedPkg.variants.reddit.hashtags, undefined, "Reddit must not invent unsupported hashtag field");
    assert.ok(mixedPkg.variants.reddit.title.includes("32"));
    assert.ok(mixedPkg.variants.devto.tagsText.includes("node"));
    assert.ok(mixedPkg.variants.bluesky.text.length <= 300);
    assert.equal(mixedPkg.variants.devto.validation.valid, true);

    // 2. All 32 platforms requested simultaneously + partial failure tolerance on 1 destination
    let batchCount32 = 0;
    const all32Pkg = await generateMultiPlatformPackage({
        masterContent: "Global Creator Launch 2026 across social, blogs, newsletters, and communities.",
        platforms: UNIVERSAL_PLATFORM_IDS,
        _routeFn: async ({ messages }) => {
            batchCount32++;
            const variants = {};
            const requestedLine = messages[0].content.match(/ONLY these requested platforms:\s*([^\n]+)/)?.[1] || "";
            const chunk = requestedLine.split(",").map((s) => s.trim()).filter(Boolean);
            for (const p of chunk) {
                if (p === "skool") continue; // simulate partial missing variant on one destination
                variants[p] = {
                    title: `${p.toUpperCase()} Creator Launch Guide`,
                    text: `Tailored ${p} post for Global Creator Launch 2026. Check it out today!`,
                    caption: `Tailored ${p} caption for Global Creator Launch 2026. Save this!`,
                    description: `Detailed ${p} overview for Global Creator Launch 2026.`,
                    hashtags: ["#CreatorLaunch", "#CortexAI"],
                    tags: ["creator", "launch"],
                    cta: "Check out our release",
                };
            }
            return {
                providerId: "google",
                modelUsed: "gemini-2.5-flash",
                fallbackUsed: false,
                attempts: [],
                parsed: { variants },
            };
        },
    });
    assert.equal(batchCount32, 4, "32 platforms must batch into 4 chunks of 8 cleanly");
    assert.equal(all32Pkg.platforms.length, 32);
    assert.ok(all32Pkg.partialErrors.skool, "Missing destination reported cleanly inside partialErrors without erasing others");
    assert.ok(all32Pkg.variants.wordpress.title);
    assert.ok(all32Pkg.variants.listmonk.title);
});

test("Validation, URL builders, quota legacy-5 bypass & frontend dynamic discovery match 32-platform contract", async () => {
    // Extended payload validation
    assert.equal(validateFormatCompatibility("reddit", "article").supported, true);
    assert.equal(validateFormatCompatibility("pinterest", "text").supported, false);
    assert.equal(validatePlatformPostPayload("reddit", { contentText: "Body only" }).valid, false);
    assert.equal(validatePlatformPostPayload("pinterest", { mediaUrl: "https://cdn.example.com/a.jpg", targetId: "board1" }).valid, true);
    assert.equal(buildPlatformPostUrl("pinterest", "998877"), "https://www.pinterest.com/pin/998877/");
    assert.ok(getComposerSchemaForPlatform("hashnode"));

    const redditCanon = buildCanonicalPayload("reddit", {
        format: "article",
        title: "Architecture Discussion",
        contentText: "Full write-up",
        targetId: "SaaS",
        linkUrl: "https://example.com",
        variantSource: "ai_generated",
    });
    assert.equal(redditCanon.platform, "reddit");
    assert.equal(redditCanon.targetId, "SaaS");
    assert.equal(redditCanon.title, "Architecture Discussion");

    // Legacy 5-platform subscription default must NOT block extended platforms, while explicit disabledPlatforms MUST block
    const origFindOne = Subscription.findOne;
    try {
        Subscription.findOne = () => ({
            status: "free",
            plan: "free",
            allowedPlatforms: ["facebook", "instagram", "youtube", "tiktok", "linkedin"],
            disabledPlatforms: ["tiktok"],
            save: async () => {},
        });
        assert.equal((await isPlatformAllowedForWorkspace("w1", "reddit")).allowed, true);
        assert.equal((await isPlatformAllowedForWorkspace("w1", "tiktok")).allowed, false);
    } finally {
        Subscription.findOne = origFindOne;
    }

    // Frontend dynamic discovery & UI bindings check
    const connectSrc = read("apps/web/src/pages/dashboard/Connect.tsx");
    assert.match(connectSrc, /\/social\/capabilities/);
    assert.match(connectSrc, /connect-credentials/);
    assert.match(connectSrc, /CREDENTIAL_FIELD_LABELS/);

    const composerSrc = read("apps/web/src/pages/dashboard/Composer.tsx");
    assert.match(composerSrc, /hydrateDynamicPlatformMeta/);
    assert.match(composerSrc, /UNIVERSAL_PLATFORM_IDS/);
    assert.match(composerSrc, /targetIdLabel/);

    const saSrc = read("apps/web/src/pages/dashboard/SuperAdmin.tsx");
    assert.match(saSrc, /\/super-admin\/platforms\/\$\{platCredTarget\.key\}\/credentials/);
    assert.match(saSrc, /\/super-admin\/platforms\/\$\{p\.key\}\/test/);

    const rootEnvEx = read(".env.example");
    assert.match(rootEnvEx, /REDDIT_CLIENT_ID/);
    assert.match(rootEnvEx, /KICK_CLIENT_ID/);
    assert.match(rootEnvEx, /NEYNAR_API_KEY/);
});
