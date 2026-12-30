import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { createApp } from "../index.js";
import { getAdProvider, getAllAdProvidersSummary } from "../ads/providers/adProvider.registry.js";
import AdvertisingConnection, { AD_PROVIDERS } from "../models/advertisingConnection.model.js";
import AdvertisingAccount from "../models/advertisingAccount.model.js";
import OAuthState from "../models/oauthState.model.js";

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

test("Ad Provider Registry registers all 9 independent providers with accurate API capabilities", () => {
    const providers = getAllAdProvidersSummary();
    assert.equal(providers.length, 9);

    for (const key of AD_PROVIDERS) {
        const adapter = getAdProvider(key);
        assert.ok(adapter, `Missing adapter for ${key}`);
        assert.equal(typeof adapter.isConfigured, "function");
        assert.equal(typeof adapter.getAuthUrl, "function");
        assert.equal(typeof adapter.exchangeCode, "function");
        assert.equal(typeof adapter.discoverAccountsAndAssets, "function");
    }

    const google = getAdProvider("google_ads");
    assert.ok(google.capabilities.youtubeWorkflowNote.includes("Demand Gen"));
    const meta = getAdProvider("meta_ads");
    assert.ok(meta.capabilities.placements.includes("messenger"));
    assert.ok(meta.capabilities.placements.includes("whatsapp_click_to_chat"));
    const x = getAdProvider("x_ads");
    assert.equal(x.usesPkce, true);
});

test("Each ad provider fails closed when credentials are missing and builds valid OAuth URLs when configured", () => {
    const prevGoogleId = process.env.GOOGLE_ADS_CLIENT_ID;
    const prevGoogleSecret = process.env.GOOGLE_ADS_CLIENT_SECRET;
    const prevGoogleDev = process.env.GOOGLE_ADS_DEVELOPER_TOKEN;

    try {
        delete process.env.GOOGLE_ADS_CLIENT_ID;
        delete process.env.GOOGLE_ADS_CLIENT_SECRET;
        delete process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
        const google = getAdProvider("google_ads");
        assert.equal(google.isConfigured(), false);
        assert.throws(() => google.getAuthUrl({ state: "s1" }), /GOOGLE_ADS/);

        process.env.GOOGLE_ADS_CLIENT_ID = "test-google-ads-cid";
        process.env.GOOGLE_ADS_CLIENT_SECRET = "test-google-ads-secret";
        process.env.GOOGLE_ADS_DEVELOPER_TOKEN = "test-dev-token";
        assert.equal(google.isConfigured(), true);
        const authUrl = google.getAuthUrl({ state: "csrf_state_123" });
        assert.ok(authUrl.startsWith("https://accounts.google.com/o/oauth2/v2/auth?"));
        assert.ok(authUrl.includes("adwords"));
        assert.ok(authUrl.includes("state=csrf_state_123"));
        assert.ok(!authUrl.includes("test-google-ads-secret"));
    } finally {
        if (prevGoogleId !== undefined) process.env.GOOGLE_ADS_CLIENT_ID = prevGoogleId;
        else delete process.env.GOOGLE_ADS_CLIENT_ID;
        if (prevGoogleSecret !== undefined) process.env.GOOGLE_ADS_CLIENT_SECRET = prevGoogleSecret;
        else delete process.env.GOOGLE_ADS_CLIENT_SECRET;
        if (prevGoogleDev !== undefined) process.env.GOOGLE_ADS_DEVELOPER_TOKEN = prevGoogleDev;
        else delete process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
    }
});

test("AdvertisingConnection and AdvertisingAccount models isolate tokens and accept all ad providers cleanly", () => {
    assert.ok(AdvertisingConnection.schema.path("encryptedAccessToken"));
    assert.ok(AdvertisingConnection.schema.path("encryptedRefreshToken"));
    assert.ok(AdvertisingConnection.schema.path("connectionHealth"));
    assert.ok(AdvertisingAccount.schema.path("workspaceOwnerId"));
    assert.ok(AdvertisingAccount.schema.path("assets.youtubeChannels"));
    assert.ok(AdvertisingAccount.schema.path("assets.facebookPages"));
    assert.ok(AdvertisingAccount.schema.path("assets.businessCenterIds"));

    // Ensure OAuthState accepts meta_ads / google_ads without legacy organic enum failures
    const oauthSample = new OAuthState({
        state: "sample_state_hex",
        provider: "google_ads",
        userId: "user_123",
        expiresAt: new Date(Date.now() + 60000),
    });
    assert.equal(oauthSample.validateSync(), undefined);
});

test("Advertising Account endpoints (/api/ads/*) fail closed with 401 when unauthenticated", async () => {
    const app = createApp();
    const server = app.listen(0);
    const port = server.address().port;

    try {
        const provRes = await httpJson(port, "GET", "/api/ads/providers");
        assert.equal(provRes.status, 401);

        const accRes = await httpJson(port, "GET", "/api/ads/accounts");
        assert.equal(accRes.status, 401);

        const oauthRes = await httpJson(port, "GET", "/api/ads/oauth/google_ads/connect");
        assert.equal(oauthRes.status, 401);

        const refreshRes = await httpJson(port, "POST", "/api/ads/connections/abc/refresh");
        assert.equal(refreshRes.status, 401);
    } finally {
        server.close();
    }
});
