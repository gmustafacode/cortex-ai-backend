import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { createApp } from "../index.js";
import { computeKpis, validateCreativeSpec, detectAudienceOverlap } from "../ads/services/adsSuite.service.js";
import { computeExperimentSignificance } from "../ads/services/adsIntelligence.service.js";
import { WORKSPACE_ROLES, WORKSPACE_ROLE_PERMISSIONS, PERMISSIONS } from "../lib/rbac.js";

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

test("Stages 15-19: KPI calculation, Creative Studio validation, and Audience overlap detection work cleanly", () => {
    const kpis = computeKpis({ spend: 100, impressions: 10000, clicks: 250, conversions: 10, revenue: 450 });
    assert.equal(kpis.ctr, 2.5);
    assert.equal(kpis.cpc, 0.4);
    assert.equal(kpis.cpm, 10);
    assert.equal(kpis.cpa, 10);
    assert.equal(kpis.roas, 4.5);

    const crWarn = validateCreativeSpec({
        provider: "x_ads",
        format: "promoted_post",
        primaryText: "x".repeat(300),
        headline: "Short",
    });
    assert.equal(crWarn.valid, false);
    assert.ok(crWarn.issues[0].includes("280"));

    const overlap = detectAudienceOverlap([
        { _id: "1", provider: "meta_ads", name: "Buyers", audienceType: "retargeting", excludedAudienceIds: [] },
        { _id: "2", provider: "meta_ads", name: "buyers", audienceType: "custom", excludedAudienceIds: [] },
    ]);
    assert.equal(overlap.length, 2);
});

test("Stages 20-25: Statistical A/B significance enforces insufficient_sample guard vs genuine winner, and Agency/Client RBAC roles preserve isolation", () => {
    const small = computeExperimentSignificance({
        control: { impressions: 20, clicks: 2 },
        variant: { impressions: 20, clicks: 5 },
    });
    assert.equal(small.significanceStatus, "insufficient_sample");
    assert.equal(small.winnerArm, null);

    const sig = computeExperimentSignificance({
        control: { impressions: 5000, clicks: 100 },
        variant: { impressions: 5000, clicks: 220 },
    });
    assert.equal(sig.significanceStatus, "significant_winner");
    assert.equal(sig.winnerArm, "variant");
    assert.ok(sig.confidencePercent >= 95);

    // Agency / Client role guarantees
    assert.ok(WORKSPACE_ROLES.CLIENT_APPROVER);
    assert.ok(WORKSPACE_ROLES.AD_MANAGER);
    assert.ok(WORKSPACE_ROLES.CREATIVE_DIRECTOR);
    assert.ok(WORKSPACE_ROLES.AGENCY_ADMIN);
    assert.ok(WORKSPACE_ROLE_PERMISSIONS.CLIENT_APPROVER.includes(PERMISSIONS.ads.spendApprove));
    assert.equal(WORKSPACE_ROLE_PERMISSIONS.CLIENT_APPROVER.includes(PERMISSIONS.ads.publish), false);
    assert.ok(WORKSPACE_ROLE_PERMISSIONS.AD_MANAGER.includes(PERMISSIONS.ads.publish));
});

test("Stages 15-25: Suite, AI Analyst, Experiments, Competitor Intel, Automation, Kill-Switch & Spend Ledger routes reject unauthenticated access", async () => {
    const { server, baseUrl } = await startServer();
    try {
        for (const p of [
            "/api/ads/suite/creatives",
            "/api/ads/suite/audiences",
            "/api/ads/suite/conversions",
            "/api/ads/suite/analytics/cross-platform",
            "/api/ads/ai-analyst/recommendations",
            "/api/ads/experiments",
            "/api/ads/competitors-intel",
            "/api/ads/automation/rules",
            "/api/ads/spend-ledger",
        ]) {
            const res = await fetch(`${baseUrl}${p}`);
            assert.equal(res.status, 401, `Expected 401 for ${p}, got ${res.status}`);
        }
    } finally {
        server.close();
    }
});
