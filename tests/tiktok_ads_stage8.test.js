import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { createApp } from "../index.js";
import {
    tiktokAdsProvider,
    mapTikTokBudgetMode,
    normalizeTikTokBudget,
    validateTikTokCreativePayload,
} from "../ads/providers/tiktokAds.provider.js";

function httpJson(port, method, path, body = null, headers = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request(
            {
                hostname: "127.0.0.1",
                port,
                path,
                method,
                headers: { "Content-Type": "application/json", ...headers },
            },
            (res) => {
                let data = "";
                res.on("data", (chunk) => (data += chunk));
                res.on("end", () => {
                    try {
                        resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null });
                    } catch {
                        resolve({ status: res.statusCode, body: data });
                    }
                });
            }
        );
        req.on("error", reject);
        if (body !== null) req.write(JSON.stringify(body));
        req.end();
    });
}

test("TikTok Ads Provider normalizes budgets, enforces Spark Ads authorization codes, and exposes v1.3 methods", async () => {
    assert.equal(mapTikTokBudgetMode("daily"), "BUDGET_MODE_DAY");
    assert.equal(mapTikTokBudgetMode("lifetime"), "BUDGET_MODE_TOTAL");
    assert.equal(normalizeTikTokBudget(25.556), 25.56);

    const invalidSpark = validateTikTokCreativePayload({
        campaign: { objective: "TRAFFIC" },
        ad: { format: "spark_ads", creative: { primaryText: "Hello" } },
    });
    assert.equal(invalidSpark.valid, false);
    assert.equal(invalidSpark.code, "TIKTOK_SPARK_AUTH_REQUIRED");

    const validSpark = validateTikTokCreativePayload({
        campaign: { objective: "VIDEO_VIEWS" },
        ad: { format: "spark_ads", creative: { tiktokAuthCode: "spark-item-auth-123" } },
    });
    assert.equal(validSpark.valid, true);

    for (const fn of [
        "launchCampaign",
        "pauseCampaign",
        "resumeCampaign",
        "fetchInsights",
        "listCustomAudiences",
        "createCustomAudience",
        "listPixels",
        "sendConversionEvent",
        "listCatalogs",
        "fetchAdReviewStatus",
    ]) {
        assert.equal(typeof tiktokAdsProvider[fn], "function", `Missing tiktokAdsProvider.${fn}`);
    }

    await assert.rejects(
        () =>
            tiktokAdsProvider.launchCampaign({
                accessToken: "tt-token",
                account: { externalAccountId: "71234567890" },
                campaign: { name: "Spark Test", objective: "TRAFFIC", budgetType: "daily", budgetAmount: 25 },
                adGroup: { name: "Ad Group 1" },
                ad: { format: "spark_ads", creative: { primaryText: "No code" } },
            }),
        (err) => err.code === "TIKTOK_SPARK_AUTH_REQUIRED"
    );
});

test("TikTok Ads routes (/api/ads/tiktok/*) fail closed with 401 when unauthenticated", async () => {
    const app = createApp();
    const server = app.listen(0);
    const port = server.address().port;

    try {
        for (const [method, path] of [
            ["GET", "/api/ads/tiktok/capabilities"],
            ["GET", "/api/ads/tiktok/insights"],
            ["GET", "/api/ads/tiktok/audiences"],
            ["POST", "/api/ads/tiktok/audiences"],
            ["GET", "/api/ads/tiktok/pixels"],
            ["POST", "/api/ads/tiktok/events"],
            ["GET", "/api/ads/tiktok/catalogs"],
            ["GET", "/api/ads/tiktok/ad-review"],
        ]) {
            const res = await httpJson(port, method, path, method === "POST" ? {} : null);
            assert.equal(res.status, 401, `${method} ${path} should return 401`);
        }
    } finally {
        server.close();
    }
});
