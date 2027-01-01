import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import http from "node:http";
import defaultApp, { createApp } from "../index.js";
import { UNIVERSAL_PLATFORM_IDS } from "../utils/platformCatalog.js";

function startTestServer() {
    const app = createApp();
    return new Promise((resolve) => {
        const server = http.createServer(app);
        server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
        });
    });
}

test("GET / returns healthy Cortex AI metadata and security headers", async () => {
    const { server, baseUrl } = await startTestServer();
    try {
        const res = await fetch(`${baseUrl}/`);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("x-content-type-options"), "nosniff");
        assert.equal(res.headers.get("x-frame-options"), "DENY");
        assert.equal(res.headers.get("x-powered-by"), null);
        const body = await res.json();
        assert.equal(body.name, "Cortex AI API");
        assert.deepEqual([...body.platforms].sort(), [...UNIVERSAL_PLATFORM_IDS].sort());
        for (const core of ["facebook", "instagram", "linkedin", "threads", "tiktok", "x", "youtube"]) {
            assert.ok(body.platforms.includes(core), `Expected core platform ${core} in GET / response`);
        }
    } finally {
        server.close();
    }
});

test("protected endpoints reject unauthenticated requests with 401", async () => {
    const { server, baseUrl } = await startTestServer();
    try {
        for (const path of [
            "/api/admin/overview",
            "/api/admin/platforms",
            "/api/billing/subscription",
            "/api/businesses",
            "/api/bio",
            "/api/competitors",
            "/api/inbox",
            "/api/inbox/saved-replies",
            "/api/notifications",
            "/api/analytics/best-times",
            "/api/posts/export",
            "/api/ai/providers",
        ]) {
            const res = await fetch(`${baseUrl}${path}`);
            assert.equal(res.status, 401, `Expected 401 for ${path}, got ${res.status}`);
        }
    } finally {
        server.close();
    }
});

test("unknown API route returns standardized JSON 404", async () => {
    const { server, baseUrl } = await startTestServer();
    try {
        const res = await fetch(`${baseUrl}/api/definitely-does-not-exist`);
        assert.equal(res.status, 404);
        const body = await res.json();
        assert.equal(body.success, false);
        assert.equal(body.code, "NOT_FOUND");
    } finally {
        server.close();
    }
});

test("stripe webhook fails closed with 503 when STRIPE_WEBHOOK_SECRET missing", async () => {
    const prev = process.env.STRIPE_WEBHOOK_SECRET;
    delete process.env.STRIPE_WEBHOOK_SECRET;
    const { server, baseUrl } = await startTestServer();
    try {
        const res = await fetch(`${baseUrl}/api/billing/webhook`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ type: "test" }),
        });
        assert.equal(res.status, 503);
        const body = await res.json();
        assert.equal(body.code, "BILLING_NOT_CONFIGURED");
    } finally {
        if (prev) process.env.STRIPE_WEBHOOK_SECRET = prev;
        server.close();
    }
});

test("default export and vercel.json are configured for Vercel serverless", () => {
    assert.equal(typeof defaultApp, "function");
    const vcPath = path.resolve(import.meta.dirname, "..", "vercel.json");
    const vc = JSON.parse(fs.readFileSync(vcPath, "utf8"));
    assert.equal(vc.builds?.[0]?.src, "index.js");
    assert.equal(vc.builds?.[0]?.use, "@vercel/node");
});
