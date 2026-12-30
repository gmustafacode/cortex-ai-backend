import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { createApp } from "../index.js";
import {
    googleAdsProvider,
    normalizeGoogleCustomerId,
    toGoogleMicros,
} from "../ads/providers/googleAds.provider.js";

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

test("Google Ads Provider normalizes Customer IDs, converts budget micros accurately, and blocks legacy VIDEO creation", async () => {
    assert.equal(normalizeGoogleCustomerId("123-456-7890"), "1234567890");
    assert.equal(toGoogleMicros(25), "25000000");
    assert.equal(toGoogleMicros(12.5), "12500000");

    for (const fn of [
        "launchCampaign",
        "pauseCampaign",
        "resumeCampaign",
        "fetchInsights",
        "listConversionActions",
        "createConversionAction",
    ]) {
        assert.equal(typeof googleAdsProvider[fn], "function", `Missing googleAdsProvider.${fn}`);
    }

    const prevToken = process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
    process.env.GOOGLE_ADS_DEVELOPER_TOKEN = "test-dev-token";
    try {
        await assert.rejects(
            () =>
                googleAdsProvider.launchCampaign({
                    accessToken: "ya29.test",
                    account: { externalAccountId: "123-456-7890" },
                    campaign: { name: "Legacy YT", campaignType: "VIDEO", budgetAmount: 20 },
                }),
            (err) => err.code === "GOOGLE_LEGACY_VIDEO_READ_ONLY"
        );
    } finally {
        if (prevToken !== undefined) process.env.GOOGLE_ADS_DEVELOPER_TOKEN = prevToken;
        else delete process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
    }
});

test("Google & YouTube Ads routes (/api/ads/google/*) fail closed with 401 when unauthenticated", async () => {
    const app = createApp();
    const server = app.listen(0);
    const port = server.address().port;

    try {
        for (const [method, path] of [
            ["GET", "/api/ads/google/capabilities"],
            ["GET", "/api/ads/google/insights"],
            ["GET", "/api/ads/google/conversions"],
            ["POST", "/api/ads/google/conversions"],
        ]) {
            const res = await httpJson(port, method, path, method === "POST" ? {} : null);
            assert.equal(res.status, 401, `${method} ${path} should return 401`);
        }
    } finally {
        server.close();
    }
});
