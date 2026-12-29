import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { encrypt, decrypt, isEncrypted, hashToken, safeEqual } from "../utils/encryption.js";
import { classifyProviderError, AdapterError, resolveAccountAccessToken, resolveAccountRefreshToken } from "../integrations/adapter.interface.js";
import { getAllPlatformCapabilities, getAdapter } from "../integrations/registry.js";
import { getLinkedInVersion } from "../controllers/linkedin/helpers.js";

test("encrypt/decrypt round-trip uses AES-256-GCM and rejects missing key", () => {
    delete process.env.ENCRYPTION_KEY;
    assert.throws(() => encrypt("secret"), /ENCRYPTION_KEY/);

    process.env.ENCRYPTION_KEY = "12345678901234567890123456789012";
    const cipher = encrypt("oauth-token-xyz");
    assert.equal(isEncrypted(cipher), true);
    assert.equal(cipher.split(":").length, 3);
    assert.equal(decrypt(cipher), "oauth-token-xyz");
    assert.notEqual(cipher, encrypt("oauth-token-xyz")); // unique IV per call
});

test("hashToken and safeEqual behave deterministically and safely", () => {
    const h1 = hashToken("abc");
    const h2 = hashToken("abc");
    assert.equal(h1.length, 64);
    assert.equal(safeEqual(h1, h2), true);
    assert.equal(safeEqual(h1, hashToken("abd")), false);
    assert.equal(safeEqual("short", "longer"), false);
});

test("classifyProviderError categorizes retryable vs needsAction errors accurately", () => {
    const e401 = classifyProviderError("youtube", { response: { status: 401, data: { error: { message: "Expired" } } } });
    assert.equal(e401.code, "AUTH_EXPIRED");
    assert.equal(e401.retryable, false);
    assert.equal(e401.needsAction, true);

    const e429 = classifyProviderError("x", { response: { status: 429, data: { detail: "Too many" } } });
    assert.equal(e429.code, "RATE_LIMITED");
    assert.equal(e429.retryable, true);
    assert.equal(e429.needsAction, false);

    const e503 = classifyProviderError("threads", { response: { status: 503 } });
    assert.equal(e503.retryable, true);

    const existing = new AdapterError("Custom", { code: "CUSTOM", needsAction: true });
    assert.equal(classifyProviderError("tiktok", existing), existing);
});

test("registry exposes all 7 required platforms with accurate adapters", () => {
    const caps = getAllPlatformCapabilities();
    const coreKeys = caps.filter((c) => c.category === "core").map((c) => c.platform).sort();
    assert.deepEqual(coreKeys, ["facebook", "instagram", "linkedin", "threads", "tiktok", "x", "youtube"]);
    assert.ok(getAdapter("youtube"));
    assert.ok(getAdapter("tiktok"));
    assert.ok(getAdapter("threads"));
    assert.equal(getAdapter("youtube").capabilities.text, false);
    assert.equal(getAdapter("youtube").capabilities.video, true);
    assert.equal(getAdapter("threads").capabilities.text, true);
});

test("resolveAccountAccessToken decrypts encryptedAccessToken when accessToken is null", () => {
    process.env.ENCRYPTION_KEY = "12345678901234567890123456789012";
    const doc = {
        accessToken: null,
        refreshToken: null,
        encryptedAccessToken: encrypt("li-real-access"),
        encryptedRefreshToken: encrypt("li-real-refresh"),
    };
    assert.equal(resolveAccountAccessToken(doc), "li-real-access");
    assert.equal(resolveAccountRefreshToken(doc), "li-real-refresh");
});

test("LinkedIn, Facebook, Instagram, and X helpers do not send raw null account.accessToken", () => {
    const root = path.resolve(import.meta.dirname, "..");
    for (const rel of [
        "controllers/linkedin/helpers.js",
        "controllers/facebook/helpers.js",
        "config/instagram.js",
        "controllers/x/textPost.controller.js",
        "controllers/x/imagePost.controller.js",
        "controllers/x/deletePost.controller.js",
        "controllers/x/analytics.controller.js",
    ]) {
        const src = fs.readFileSync(path.join(root, rel), "utf8");
        assert.match(src, /resolveAccountAccessToken/, `${rel} must decrypt via resolveAccountAccessToken`);
    }
});

test("getLinkedInVersion upgrades sunset 202501 to active version 202611", () => {
    const prev = process.env.LINKEDIN_VERSION;
    try {
        process.env.LINKEDIN_VERSION = "202501";
        assert.equal(getLinkedInVersion(), "202611");
        process.env.LINKEDIN_VERSION = "20250101";
        assert.equal(getLinkedInVersion(), "202611");
        process.env.LINKEDIN_VERSION = "202611";
        assert.equal(getLinkedInVersion(), "202611");
        delete process.env.LINKEDIN_VERSION;
        assert.equal(getLinkedInVersion(), "202611");
    } finally {
        if (prev === undefined) delete process.env.LINKEDIN_VERSION;
        else process.env.LINKEDIN_VERSION = prev;
    }
});
