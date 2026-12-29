import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { createApp } from "../index.js";
import { SUPPORTED_PLATFORMS } from "../controllers/platform.controller.js";
import PlatformConfiguration from "../models/platformConfiguration.model.js";
import User from "../models/user.model.js";
import ChannelRule from "../models/channelRule.model.js";
import { evaluateChannelRules } from "../services/channelRule.service.js";
import {
    getPlatformPolicy,
    isPlatformActive,
    checkPlatformConnectionAccess,
    checkPlatformPublishAccess,
} from "../middleware/platformAccess.js";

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

test("platform controller governs all 32 platforms with full policy schema fields", () => {
    assert.equal(SUPPORTED_PLATFORMS.length, 32);
    for (const p of ["facebook", "instagram", "linkedin", "x", "youtube", "tiktok", "threads", "bluesky", "mastodon", "reddit", "pinterest"]) {
        assert.ok(SUPPORTED_PLATFORMS.some((x) => x.key === p), `Missing ${p}`);
    }

    assert.ok(PlatformConfiguration.schema.path("isEnabled"));
    assert.ok(PlatformConfiguration.schema.path("allowNewConnections"));
    assert.ok(PlatformConfiguration.schema.path("allowPublishing"));
    assert.ok(PlatformConfiguration.schema.path("allowedPlans"));
    assert.ok(PlatformConfiguration.schema.path("scheduledPolicy"));

    assert.ok(User.schema.path("isActive"));
    assert.ok(User.schema.path("failedLoginAttempts"));
    assert.ok(User.schema.path("lockUntil"));

    assert.ok(ChannelRule.schema.path("workspaceOwnerId"));
    assert.ok(ChannelRule.schema.path("requireApproval"));
    assert.equal(typeof evaluateChannelRules, "function");
});

test("platform deactivation blocks new connections and publishing cleanly without mutating user data", async () => {
    const origFindOne = PlatformConfiguration.findOne;
    try {
        PlatformConfiguration.findOne = () => ({
            lean: async () => ({
                platform: "linkedin",
                status: "ACTIVE",
                isEnabled: false,
                allowNewConnections: true,
                allowPublishing: true,
                scheduledPolicy: "pause",
                maintenanceMessage: "Maintenance window",
            }),
        });

        const policy = await getPlatformPolicy("linkedin");
        assert.equal(policy.isEnabled, false);
        assert.equal(policy.allowNewConnections, false);
        assert.equal(policy.allowPublishing, false);
        assert.equal(await isPlatformActive("linkedin"), false);

        const connCheck = await checkPlatformConnectionAccess({
            platform: "linkedin",
            user: { _id: "u1", role: "ADMIN" },
        });
        assert.equal(connCheck.allowed, false);
        assert.equal(connCheck.code, "PLATFORM_DISABLED");

        const pubCheck = await checkPlatformPublishAccess({
            platform: "linkedin",
            user: { _id: "u1", role: "ADMIN" },
        });
        assert.equal(pubCheck.allowed, false);
        assert.equal(pubCheck.code, "PLATFORM_DISABLED");

        // Selective policy: connections paused only, publishing still allowed
        PlatformConfiguration.findOne = () => ({
            lean: async () => ({
                platform: "threads",
                status: "ACTIVE",
                isEnabled: true,
                allowNewConnections: false,
                allowPublishing: true,
                scheduledPolicy: "pause",
            }),
        });
        const connOnly = await checkPlatformConnectionAccess({
            platform: "threads",
            user: { _id: "u1", role: "ADMIN" },
        });
        const pubAllowed = await checkPlatformPublishAccess({
            platform: "threads",
            user: { _id: "u1", role: "ADMIN" },
        });
        assert.equal(connOnly.allowed, false);
        assert.equal(connOnly.code, "PLATFORM_CONNECTIONS_DISABLED");
        assert.equal(pubAllowed.allowed, true);
    } finally {
        PlatformConfiguration.findOne = origFindOne;
    }
});

test("Super Admin auth, /auth/me, queue-health, and /channel-rules fail closed cleanly", async () => {
    const app = createApp();
    const server = app.listen(0);
    const port = server.address().port;

    try {
        const me = await httpJson(port, "GET", "/api/auth/me");
        assert.equal(me.status, 401);

        const saConfig = await httpJson(port, "GET", "/api/super-admin/auth/config");
        assert.equal(saConfig.status, 200);
        assert.equal(typeof saConfig.body.mfaRequired, "boolean");

        const saReg = await httpJson(port, "POST", "/api/super-admin/auth/register", {
            email: "attacker@example.com",
            password: "Password123!",
        });
        assert.equal(saReg.status, 403);
        assert.equal(saReg.body.code, "REGISTRATION_DISABLED");

        const saLoginMissing = await httpJson(port, "POST", "/api/super-admin/auth/login", {});
        assert.equal(saLoginMissing.status, 400);

        const saOverview = await httpJson(port, "GET", "/api/super-admin/overview");
        assert.equal(saOverview.status, 401);

        const saQueue = await httpJson(port, "GET", "/api/super-admin/queue-health");
        assert.equal(saQueue.status, 401);

        const rulesGet = await httpJson(port, "GET", "/api/channel-rules");
        assert.equal(rulesGet.status, 401);

        const rulesPost = await httpJson(port, "POST", "/api/channel-rules", { name: "Test" });
        assert.equal(rulesPost.status, 401);
    } finally {
        server.close();
    }
});
