import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { createApp } from "../index.js";
import { PROVIDER_CAMPAIGN_SPECS, getProviderCampaignSpec, validateCampaignSpec } from "../ads/providerSpecs.js";
import AdvertisingCampaign, { AD_CAMPAIGN_STATUSES } from "../models/advertisingCampaign.model.js";
import AdvertisingAdGroup from "../models/advertisingAdGroup.model.js";
import AdvertisingAd from "../models/advertisingAd.model.js";
import AdvertisingAuditLog from "../models/advertisingAuditLog.model.js";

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

test("PROVIDER_CAMPAIGN_SPECS defines authentic capabilities for all 9 providers + YouTube via Google Ads", () => {
    for (const p of [
        "meta_ads",
        "google_ads",
        "tiktok_ads",
        "linkedin_ads",
        "x_ads",
        "pinterest_ads",
        "snapchat_ads",
        "microsoft_ads",
        "reddit_ads",
    ]) {
        const spec = getProviderCampaignSpec(p);
        assert.ok(spec, `Missing spec for ${p}`);
        assert.ok(spec.objectives.length > 0);
        assert.ok(spec.formats.length > 0);
        assert.ok(spec.bidStrategies.length > 0);
    }

    assert.equal(getProviderCampaignSpec("youtube_ads").provider, "google_ads");
    assert.ok(PROVIDER_CAMPAIGN_SPECS.google_ads.campaignTypes.includes("DEMAND_GEN"));
});

test("validateCampaignSpec prevents silent currency conversion, unsupported objectives, and text overflow", () => {
    const currencyMismatch = validateCampaignSpec({
        provider: "meta_ads",
        account: { currency: "EUR" },
        campaign: { name: "Test", objective: "OUTCOME_TRAFFIC", budgetType: "daily", budgetAmount: 20, currency: "USD" },
    });
    assert.equal(currencyMismatch.valid, false);
    assert.ok(currencyMismatch.errors.some((e) => e.includes("Currency mismatch")));

    const badObjective = validateCampaignSpec({
        provider: "linkedin_ads",
        account: { currency: "USD" },
        campaign: { name: "Test", objective: "OUTCOME_SALES", budgetType: "daily", budgetAmount: 20, currency: "USD" },
    });
    assert.equal(badObjective.valid, false);

    const validMeta = validateCampaignSpec({
        provider: "meta_ads",
        account: { currency: "USD" },
        campaign: {
            name: "Launch Q1",
            objective: "OUTCOME_TRAFFIC",
            budgetType: "daily",
            budgetAmount: 25,
            currency: "USD",
            tracking: { pixelId: "12345" },
        },
        adGroup: { name: "US Audience" },
        ad: { name: "Hero Ad", format: "single_image", creative: { primaryText: "Short copy", headline: "Hello" } },
    });
    assert.equal(validMeta.valid, true);
    assert.equal(validMeta.errors.length, 0);
});

test("Stage 5 Advertising Campaign/AdGroup/Ad/Audit schemas enforce proper structure and statuses", () => {
    for (const s of ["draft", "awaiting_approval", "approved", "in_review", "active", "paused", "rejected", "error"]) {
        assert.ok(AD_CAMPAIGN_STATUSES.includes(s));
    }
    assert.ok(AdvertisingCampaign.schema.path("spendConfirmation.confirmed"));
    assert.ok(AdvertisingCampaign.schema.path("externalCampaignId"));
    assert.ok(AdvertisingAdGroup.schema.path("targeting.locations"));
    assert.ok(AdvertisingAd.schema.path("creative.destinationUrl"));
    assert.ok(AdvertisingAuditLog.schema.path("financialImpact"));
});

test("Self-service Ads Manager endpoints fail closed with 401 when unauthenticated", async () => {
    const app = createApp();
    const server = app.listen(0);
    const port = server.address().port;

    try {
        for (const [method, path] of [
            ["GET", "/api/ads/specs"],
            ["GET", "/api/ads/overview"],
            ["GET", "/api/ads/campaigns"],
            ["POST", "/api/ads/campaigns"],
            ["POST", "/api/ads/campaigns/123/launch"],
            ["GET", "/api/ads/ad-groups"],
            ["GET", "/api/ads/ads"],
            ["GET", "/api/ads/audit-logs"],
        ]) {
            const res = await httpJson(port, method, path, method === "POST" ? {} : null);
            assert.equal(res.status, 401, `${method} ${path} should return 401 when unauthenticated`);
        }
    } finally {
        server.close();
    }
});
