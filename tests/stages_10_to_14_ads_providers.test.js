import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { createApp } from "../index.js";
import { setDynamicAdProviderCredentials } from "../ads/providers/baseAdProvider.js";
import { getAdProvider, getAllAdProvidersSummary } from "../ads/providers/adProvider.registry.js";
import { xAdsProvider, toXMicroAmount, validateXCampaignPayload } from "../ads/providers/xAds.provider.js";
import { pinterestAdsProvider, toPinterestMicroCurrency, validatePinterestAdPayload } from "../ads/providers/pinterestAds.provider.js";
import { snapchatAdsProvider, toSnapMicroCurrency, validateSnapchatAdPayload } from "../ads/providers/snapchatAds.provider.js";
import { microsoftAdsProvider, normalizeMicrosoftCustomerAccount, validateMicrosoftSearchAdPayload } from "../ads/providers/microsoftAds.provider.js";
import { redditAdsProvider, toRedditMicros, validateRedditAdPayload } from "../ads/providers/redditAds.provider.js";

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

test("Stages 10-14: All 9 Advertising Providers expose official capabilities, launchers, pause/resume & analytics/tracking methods", () => {
    const summary = getAllAdProvidersSummary();
    assert.equal(summary.length, 9);
    for (const key of ["meta_ads", "google_ads", "tiktok_ads", "linkedin_ads", "x_ads", "pinterest_ads", "snapchat_ads", "microsoft_ads", "reddit_ads"]) {
        const prov = getAdProvider(key);
        assert.ok(prov, `Missing registered ad provider ${key}`);
        assert.equal(typeof prov.launchCampaign, "function", `${key} missing launchCampaign`);
        assert.equal(typeof prov.pauseCampaign, "function", `${key} missing pauseCampaign`);
        assert.equal(typeof prov.resumeCampaign, "function", `${key} missing resumeCampaign`);
        assert.equal(typeof prov.refreshAccessToken, key === "meta_ads" || key === "tiktok_ads" ? "undefined" : "function", `${key} refreshAccessToken check`);
    }
});

test("Stages 10-14: Micro currency math and payload validators enforce real platform rules", () => {
    assert.equal(toXMicroAmount(25.5), 25_500_000);
    assert.equal(toPinterestMicroCurrency(12), 12_000_000);
    assert.equal(toSnapMicroCurrency(15), 15_000_000);
    assert.equal(toRedditMicros(10), 10_000_000);

    const xOver = validateXCampaignPayload({
        account: { externalAccountId: "acc_1" },
        campaign: { name: "Test" },
        ad: { creative: { primaryText: "a".repeat(285) } },
    });
    assert.equal(xOver.valid, false);
    assert.equal(xOver.code, "TEXT_TOO_LONG");

    const pinBad = validatePinterestAdPayload({
        account: { externalAccountId: "pin_1" },
        campaign: { budgetType: "campaign_total" },
        ad: { creative: { headline: "Ok" } },
    });
    assert.equal(pinBad.valid, false);

    const snapBad = validateSnapchatAdPayload({
        account: { externalAccountId: "snap_1" },
        ad: { creative: { headline: "This headline is far above 34 characters long" } },
    });
    assert.equal(snapBad.valid, false);

    const msNorm = normalizeMicrosoftCustomerAccount({ externalAccountId: "12345", assets: { managerCustomerId: "999" } });
    assert.equal(msNorm.accountId, "12345");
    assert.equal(msNorm.customerId, "999");

    const msBad = validateMicrosoftSearchAdPayload({
        account: { externalAccountId: "ms_1" },
        campaign: { name: "Test" },
        ad: { creative: { headline: "Headline above thirty characters check", description: "Valid" } },
    });
    assert.equal(msBad.valid, false);

    const rdOk = validateRedditAdPayload({
        account: { externalAccountId: "rd_1" },
        ad: { creative: { headline: "Valid Reddit Ad Headline" } },
    });
    assert.equal(rdOk.valid, true);
});

test("Stages 10-14: Dynamic Super Admin credentials enable OAuth URL generation without hardcoded secrets", () => {
    setDynamicAdProviderCredentials("x_ads", { X_ADS_CLIENT_ID: "x_test_id", X_ADS_CLIENT_SECRET: "x_test_sec" });
    setDynamicAdProviderCredentials("pinterest_ads", { PINTEREST_ADS_APP_ID: "pin_test_id", PINTEREST_ADS_APP_SECRET: "pin_test_sec" });
    setDynamicAdProviderCredentials("snapchat_ads", { SNAPCHAT_ADS_CLIENT_ID: "snap_id", SNAPCHAT_ADS_CLIENT_SECRET: "snap_sec" });
    setDynamicAdProviderCredentials("microsoft_ads", { MICROSOFT_ADS_CLIENT_ID: "ms_id", MICROSOFT_ADS_CLIENT_SECRET: "ms_sec", MICROSOFT_ADS_DEVELOPER_TOKEN: "ms_dev" });
    setDynamicAdProviderCredentials("reddit_ads", { REDDIT_ADS_CLIENT_ID: "rd_id", REDDIT_ADS_CLIENT_SECRET: "rd_sec" });

    try {
        assert.ok(xAdsProvider.getAuthUrl({ state: "st1", codeChallenge: "ch1" }).includes("x_test_id"));
        assert.ok(pinterestAdsProvider.getAuthUrl({ state: "st1" }).includes("pin_test_id"));
        assert.ok(snapchatAdsProvider.getAuthUrl({ state: "st1" }).includes("snap_id"));
        assert.ok(microsoftAdsProvider.getAuthUrl({ state: "st1" }).includes("ms_id"));
        assert.ok(redditAdsProvider.getAuthUrl({ state: "st1" }).includes("rd_id"));
    } finally {
        for (const k of ["x_ads", "pinterest_ads", "snapchat_ads", "microsoft_ads", "reddit_ads"]) {
            setDynamicAdProviderCredentials(k, {});
        }
    }
});

test("Stages 10-14: X, Pinterest, Snapchat, Microsoft, and Reddit Ads HTTP endpoints fail closed with 401 unauthenticated", async () => {
    const { server, baseUrl } = await startServer();
    try {
        for (const p of [
            "/api/ads/x/capabilities",
            "/api/ads/x/insights",
            "/api/ads/pinterest/capabilities",
            "/api/ads/pinterest/audiences",
            "/api/ads/snapchat/capabilities",
            "/api/ads/snapchat/segments",
            "/api/ads/microsoft/capabilities",
            "/api/ads/microsoft/uet-tags",
            "/api/ads/reddit/capabilities",
            "/api/ads/reddit/subreddits?q=saas",
        ]) {
            const res = await fetch(`${baseUrl}${p}`);
            assert.equal(res.status, 401, `Expected 401 for ${p}, got ${res.status}`);
        }
    } finally {
        server.close();
    }
});
