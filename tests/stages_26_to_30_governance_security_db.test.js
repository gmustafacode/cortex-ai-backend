import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { createApp } from "../index.js";
import { verifyAllDatabaseSchemas } from "../scripts/verify-db-indexes.js";

function startServer() {
    const app = createApp();
    return new Promise((resolve) => {
        const server = http.createServer(app);
        server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
        });
    });
}

test("Stage 28: All Mongoose models and compound indexes load and validate without schema errors", async () => {
    const res = await verifyAllDatabaseSchemas({ syncLive: false });
    assert.ok(res.modelFilesCount >= 40, `Expected 40+ model files, got ${res.modelFilesCount}`);
    const names = res.report.map((r) => r.modelName);
    for (const expected of [
        "User",
        "Workspace",
        "SocialAccount",
        "ScheduledPost",
        "AdvertisingAccount",
        "AdvertisingCampaign",
        "AdvertisingCreative",
        "AdvertisingAudience",
        "AdvertisingConversionSource",
        "AdvertisingMetricSnapshot",
        "AdvertisingExperiment",
        "AdvertisingCompetitorIntel",
        "AdvertisingAutomationRule",
        "AdvertisingRuleExecution",
        "AiAdRecommendation",
        "PlatformConfiguration",
        "Subscription",
    ]) {
        assert.ok(names.includes(expected), `Expected Mongoose model ${expected} to be verified`);
    }
});

test("Stages 26-27: Super Admin Ads Governance routes fail closed (401/403) and new mutation endpoints enforce auth", async () => {
    const { server, baseUrl } = await startServer();
    try {
        for (const [method, endpoint] of [
            ["GET", "/api/super-admin/ads/overview"],
            ["GET", "/api/super-admin/ads/audit-logs"],
            ["PUT", "/api/super-admin/ads/providers/meta_ads/credentials"],
            ["POST", "/api/super-admin/ads/providers/meta_ads/test"],
            ["POST", "/api/super-admin/ads/providers/meta_ads/freeze"],
            ["POST", "/api/ads/campaigns/bulk-action"],
            ["POST", "/api/ads/kill-switch"],
            ["POST", "/api/ads/ai-analyst/analyze"],
        ]) {
            const res = await fetch(`${baseUrl}${endpoint}`, {
                method,
                headers: { "Content-Type": "application/json" },
                body: method === "GET" ? undefined : JSON.stringify({}),
            });
            assert.equal(res.status, 401, `Expected 401 for ${method} ${endpoint}, got ${res.status}`);
        }
    } finally {
        server.close();
    }
});
