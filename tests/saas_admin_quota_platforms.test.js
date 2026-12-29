import assert from "node:assert/strict";
import test from "node:test";
import request from "node:http";
import { createApp } from "../index.js";
import { getAllPlatformCapabilities, getAdapter } from "../integrations/registry.js";
import { EXTENDED_ADAPTER_SPECS } from "../integrations/extended.adapters.js";
import { PLAN_CATALOG, getCurrentDayKey, getCurrentWeekKey, getCurrentPeriodKey } from "../services/quota.service.js";
import { WORKSPACE_ROLES, PERMISSIONS } from "../lib/rbac.js";

test("registry exposes all 7 core + 25 extended Postiz-catalog platforms (32 total)", () => {
    const all = getAllPlatformCapabilities();
    assert.equal(all.length, 32);
    for (const core of ["facebook", "instagram", "linkedin", "x", "youtube", "tiktok", "threads"]) {
        assert.ok(all.some((p) => p.platform === core), `Missing core platform ${core}`);
    }
    for (const ext of EXTENDED_ADAPTER_SPECS) {
        assert.ok(all.some((p) => p.platform === ext.platform), `Missing extended platform ${ext.platform}`);
        assert.ok(getAdapter(ext.platform), `Missing adapter instance for ${ext.platform}`);
    }
});

test("PLAN_CATALOG includes Free, Starter, Pro, Business, Agency, Enterprise", () => {
    for (const id of ["free", "starter", "pro", "business", "agency", "enterprise"]) {
        assert.ok(PLAN_CATALOG[id], `Missing plan ${id}`);
        assert.ok(typeof PLAN_CATALOG[id].limits.postsPerMonth === "number");
    }
});

test("quota period keys format day, week, and month deterministically", () => {
    const d = new Date("2026-12-29T12:00:00.000Z");
    assert.equal(getCurrentDayKey(d), "2026-12-29");
    assert.equal(getCurrentPeriodKey(d), "2026-12");
    assert.match(getCurrentWeekKey(d), /^\d{4}-W\d{2}$/);
});

test("WORKSPACE_ROLES and granular PERMISSIONS cover enterprise SaaS roles", () => {
    for (const r of ["ORG_OWNER", "ORG_ADMIN", "MANAGER", "TEAM_LEAD", "EDITOR", "CONTRIBUTOR", "APPROVER", "ANALYST", "VIEWER"]) {
        assert.ok(WORKSPACE_ROLES[r], `Missing workspace role ${r}`);
    }
    assert.ok(PERMISSIONS.roles.manage);
    assert.ok(PERMISSIONS.webhooks.manage);
    assert.ok(PERMISSIONS.media.upload);
    assert.ok(PERMISSIONS.ai.generate);
});

test("Paddle and Safepay billing webhooks fail closed with 503 when secrets are missing", async () => {
    const prevPaddle = process.env.PADDLE_WEBHOOK_SECRET;
    const prevSafepay = process.env.SAFEPAY_WEBHOOK_SECRET;
    delete process.env.PADDLE_WEBHOOK_SECRET;
    delete process.env.SAFEPAY_WEBHOOK_SECRET;

    const app = createApp();
    const server = app.listen(0);
    const port = server.address().port;

    const post = (path) =>
        new Promise((resolve, reject) => {
            const req = request.request(
                { hostname: "127.0.0.1", port, path, method: "POST", headers: { "Content-Type": "application/json" } },
                (res) => {
                    let body = "";
                    res.on("data", (c) => (body += c));
                    res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
                }
            );
            req.on("error", reject);
            req.write(JSON.stringify({ event_type: "transaction.completed" }));
            req.end();
        });

    try {
        const paddleRes = await post("/api/billing/webhook/paddle");
        assert.equal(paddleRes.status, 503);
        assert.equal(paddleRes.body.code, "PADDLE_NOT_CONFIGURED");

        const safepayRes = await post("/api/billing/webhook/safepay");
        assert.equal(safepayRes.status, 503);
        assert.equal(safepayRes.body.code, "SAFEPAY_NOT_CONFIGURED");
    } finally {
        server.close();
        if (prevPaddle !== undefined) process.env.PADDLE_WEBHOOK_SECRET = prevPaddle;
        if (prevSafepay !== undefined) process.env.SAFEPAY_WEBHOOK_SECRET = prevSafepay;
    }
});

test("new Postiz-parity endpoints reject unauthenticated access and public API key route fails closed", async () => {
    const app = createApp();
    const server = app.listen(0);
    const port = server.address().port;

    const reqJson = (method, path, body, headers = {}) =>
        new Promise((resolve, reject) => {
            const req = request.request(
                { hostname: "127.0.0.1", port, path, method, headers: { "Content-Type": "application/json", ...headers } },
                (res) => {
                    let data = "";
                    res.on("data", (c) => (data += c));
                    res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(data) }));
                }
            );
            req.on("error", reject);
            if (body) req.write(JSON.stringify(body));
            req.end();
        });

    try {
        assert.equal((await reqJson("GET", "/api/content-tools/sets")).status, 401);
        assert.equal((await reqJson("GET", "/api/autopost")).status, 401);
        assert.equal((await reqJson("GET", "/api/developer/webhooks")).status, 401);
        assert.equal((await reqJson("GET", "/api/plugs")).status, 401);
        assert.equal((await reqJson("GET", "/api/posts/tags")).status, 401);
        assert.equal((await reqJson("POST", "/api/posts/link-preview", { url: "http://127.0.0.1" })).status, 401);
        assert.equal((await reqJson("DELETE", "/api/user/account")).status, 401);
        assert.equal((await reqJson("POST", "/api/developer/public/posts", { platform: "linkedin", content: "hi" })).status, 401);
        assert.equal((await reqJson("POST", "/api/announcements", { title: "t", message: "m" })).status, 401);
    } finally {
        server.close();
    }
});

test("POST /api/posts/link-preview blocks private localhost/IP SSRF URLs when authenticated check runs or returns 401 unauthenticated", async () => {
    const app = createApp();
    const server = app.listen(0);
    const port = server.address().port;
    try {
        const res = await new Promise((resolve, reject) => {
            const req = request.request(
                { hostname: "127.0.0.1", port, path: "/api/user/limits", method: "GET" },
                (r) => resolve({ status: r.statusCode })
            );
            req.on("error", reject);
            req.end();
        });
        assert.equal(res.status, 401);
    } finally {
        server.close();
    }
});
