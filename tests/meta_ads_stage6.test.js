import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { createApp } from "../index.js";
import {
    metaAdsProvider,
    toMetaMinorUnits,
    normalizeActId,
    mapMetaPlacements,
} from "../ads/providers/metaAds.provider.js";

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

test("Meta Ads Provider helper handles currency minor units, act_ prefix, and placements accurately", () => {
    assert.equal(toMetaMinorUnits(25, "USD"), 2500);
    assert.equal(toMetaMinorUnits(5000, "JPY"), 5000);
    assert.equal(normalizeActId("123456789"), "act_123456789");
    assert.equal(normalizeActId("act_999"), "act_999");

    const placed = mapMetaPlacements([
        "facebook_feed",
        "instagram_reels",
        "messenger_inbox",
        "whatsapp_click_to_chat",
        "threads_eligible_only",
    ]);
    assert.ok(placed.publisher_platforms.includes("facebook"));
    assert.ok(placed.publisher_platforms.includes("instagram"));
    assert.ok(placed.publisher_platforms.includes("messenger"));
    assert.ok(placed.publisher_platforms.includes("threads"));

    for (const fn of [
        "launchCampaign",
        "pauseCampaign",
        "resumeCampaign",
        "archiveCampaign",
        "fetchInsights",
        "listCustomAudiences",
        "createCustomAudience",
        "listCatalogs",
        "listLeadForms",
        "fetchLeads",
        "sendConversionEvent",
        "generatePreview",
        "getDiagnostics",
    ]) {
        assert.equal(typeof metaAdsProvider[fn], "function", `Missing metaAdsProvider.${fn}`);
    }
});

test("Meta Ads Hub routes (/api/ads/meta/*) fail closed with 401 when unauthenticated", async () => {
    const app = createApp();
    const server = app.listen(0);
    const port = server.address().port;

    try {
        for (const [method, path] of [
            ["GET", "/api/ads/meta/diagnostics"],
            ["GET", "/api/ads/meta/insights"],
            ["GET", "/api/ads/meta/audiences"],
            ["POST", "/api/ads/meta/audiences"],
            ["GET", "/api/ads/meta/catalogs"],
            ["GET", "/api/ads/meta/lead-forms"],
            ["GET", "/api/ads/meta/leads/123"],
            ["POST", "/api/ads/meta/capi/events"],
            ["GET", "/api/ads/meta/previews/123"],
        ]) {
            const res = await httpJson(port, method, path, method === "POST" ? {} : null);
            assert.equal(res.status, 401, `${method} ${path} should return 401`);
        }
    } finally {
        server.close();
    }
});
