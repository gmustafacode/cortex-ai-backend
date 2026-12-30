import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { createApp } from "../index.js";
import {
    linkedinAdsProvider,
    encodeLinkedInUrn,
    toLinkedInMoney,
    validateLinkedInCampaignPayload,
} from "../ads/providers/linkedinAds.provider.js";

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

test("LinkedIn Ads Provider formats money, encodes URNs, prevents currency mismatch, and exposes REST v202611 methods", async () => {
    assert.equal(encodeLinkedInUrn("urn:li:sponsoredAccount:501234"), "urn%3Ali%3AsponsoredAccount%3A501234");
    assert.deepEqual(toLinkedInMoney(45.5, "eur"), { amount: "45.50", currencyCode: "EUR" });

    const mismatch = validateLinkedInCampaignPayload({
        account: { currency: "GBP" },
        campaign: { currency: "USD" },
    });
    assert.equal(mismatch.valid, false);
    assert.equal(mismatch.code, "CURRENCY_MISMATCH");

    for (const fn of [
        "refreshAccessToken",
        "listCampaignGroups",
        "createCampaignGroup",
        "launchCampaign",
        "pauseCampaign",
        "resumeCampaign",
        "fetchInsights",
        "fetchMatchedAudiences",
        "listConversionRules",
        "createConversionRule",
        "listLeadGenForms",
    ]) {
        assert.equal(typeof linkedinAdsProvider[fn], "function", `Missing linkedinAdsProvider.${fn}`);
    }

    await assert.rejects(
        () =>
            linkedinAdsProvider.launchCampaign({
                accessToken: "li-token",
                account: { externalAccountId: "501234", currency: "EUR" },
                campaign: { name: "B2B Leads", currency: "USD", budgetAmount: 50 },
            }),
        (err) => err.code === "CURRENCY_MISMATCH"
    );
});

test("LinkedIn Ads routes (/api/ads/linkedin/*) fail closed with 401 when unauthenticated", async () => {
    const app = createApp();
    const server = app.listen(0);
    const port = server.address().port;

    try {
        for (const [method, path] of [
            ["GET", "/api/ads/linkedin/capabilities"],
            ["GET", "/api/ads/linkedin/insights"],
            ["GET", "/api/ads/linkedin/campaign-groups"],
            ["POST", "/api/ads/linkedin/campaign-groups"],
            ["GET", "/api/ads/linkedin/audiences"],
            ["GET", "/api/ads/linkedin/conversions"],
            ["POST", "/api/ads/linkedin/conversions"],
            ["GET", "/api/ads/linkedin/lead-forms"],
        ]) {
            const res = await httpJson(port, method, path, method === "POST" ? {} : null);
            assert.equal(res.status, 401, `${method} ${path} should return 401`);
        }
    } finally {
        server.close();
    }
});
