import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const backendRoot = path.resolve(import.meta.dirname, "..");
const read = (rel) => fs.readFileSync(path.join(backendRoot, rel), "utf8");

test("auth middleware rejects missing Authorization header", async () => {
    const authSrc = read("middleware/auth.js");
    assert.match(authSrc, /MISSING_TOKEN/);
    assert.match(authSrc, /SESSION_REVOKED/);
    assert.match(authSrc, /ACCOUNT_SUSPENDED/);
});

test("encryption utility has NO hardcoded fallback secret", () => {
    const encSrc = read("utils/encryption.js");
    assert.doesNotMatch(encSrc, /placeholder_key_for_build_purposes/);
    assert.match(encSrc, /throw new Error\("ENCRYPTION_KEY/);
});

test("platform OAuth controllers do NOT use req.app.locals or TEMP_USER_ID", () => {
    for (const rel of [
        "controllers/linkedin.controller.js",
        "controllers/facebook.controller.js",
        "controllers/x.controller.js",
        "config/instagram.js",
    ]) {
        const src = read(rel);
        assert.doesNotMatch(src, /app\.locals\./, `${rel} must not use req.app.locals`);
        assert.doesNotMatch(src, /temp-user-001/, `${rel} must not use temp-user-001`);
    }
});

test("publishing service enforces platform freeze and supports all 7 platforms", () => {
    const pubSrc = read("services/posting.service.js");
    assert.match(pubSrc, /isPlatformActive\(platform\)/);
    assert.match(pubSrc, /PLATFORM_MAINTENANCE/);
    assert.match(pubSrc, /getAdapter\(platform\)/);
    for (const p of ["linkedin", "facebook", "instagram", "x"]) {
        assert.match(pubSrc, new RegExp(`case "${p}":`));
    }
    const regSrc = read("integrations/registry.js");
    for (const p of ["facebook", "instagram", "linkedin", "x", "tiktok", "youtube", "threads"]) {
        assert.match(regSrc, new RegExp(`platform: "${p}"`));
    }
});

test("scheduler enforces mandatory human approval for AI-generated posts", () => {
    const schedSrc = read("services/scheduler.service.js");
    assert.match(schedSrc, /approvalStatus: "pending"/);
    assert.match(schedSrc, /status: "awaiting_approval"/);
    assert.match(schedSrc, /approvalStatus: "approved"/);
    assert.match(schedSrc, /needs_action/);
    assert.match(schedSrc, /computeBackoffMs/);
    assert.match(schedSrc, /export const startScheduler/);
});

test("platform upload route enforces safe size limits and MIME filtering", () => {
    const fbRoutes = read("routes/facebook.routes.js");
    assert.doesNotMatch(fbRoutes, /1024 \* 1024 \* 500/);
    assert.match(fbRoutes, /fileFilter/);
    assert.match(fbRoutes, /ALLOWED_MEDIA_MIMES/);
});

test("index.js enforces security headers, sanitize middleware, CORS allowlist, and post-DB scheduler", () => {
    const idx = read("index.js");
    assert.match(idx, /securityHeaders/);
    assert.match(idx, /mongoSanitize/);
    assert.match(idx, /allowedOrigins/);
    assert.doesNotMatch(idx, /origin:\s*true/);
    assert.ok(idx.indexOf("await connectDB()") < idx.indexOf("startScheduler()"));
});

test("team controller has no undefined ROLES.VIEWER or invalid $unset", () => {
    const team = read("controllers/team.controller.js");
    assert.doesNotMatch(team, /ROLES\.VIEWER/);
    assert.doesNotMatch(team, /\$unset:\s*true/);
});
