import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { youtubeAdapter, getYouTubeOAuthConfig, getYouTubeOAuthDiagnostics, maskClientId } from "../integrations/youtube.adapter.js";

const PROD_CLIENT_ID = "991447824013-q4dbdjm3f0bsbqmu3r7296q4rlakll1g.apps.googleusercontent.com";
const OLD_CLIENT_ID = "613874811834-u389blcp3omv5d08cuvlsqoosnbc12ft.apps.googleusercontent.com";
const PROD_REDIRECT = "https://www.socialsync.developersphere.dev/api/social/youtube/callback";

function withEnv(vars, fn) {
    const prev = {};
    for (const k of Object.keys(vars)) {
        prev[k] = process.env[k];
        if (vars[k] === undefined) delete process.env[k];
        else process.env[k] = vars[k];
    }
    try {
        return fn();
    } finally {
        for (const k of Object.keys(vars)) {
            if (prev[k] === undefined) delete process.env[k];
            else process.env[k] = prev[k];
        }
    }
}

test("YouTube OAuth NEVER falls back to GOOGLE_CLIENT_ID when YOUTUBE_CLIENT_ID is unset", () => {
    withEnv(
        {
            YOUTUBE_CLIENT_ID: undefined,
            YOUTUBE_CLIENT_SECRET: undefined,
            YOUTUBE_REDIRECT_URI: PROD_REDIRECT,
            GOOGLE_CLIENT_ID: OLD_CLIENT_ID,
            GOOGLE_CLIENT_SECRET: "google-secret-value",
        },
        () => {
            assert.equal(youtubeAdapter.isConfigured(), false);
            assert.equal(getYouTubeOAuthConfig().clientId, "");
            assert.throws(() => youtubeAdapter.getAuthUrl({ state: "test-state" }), /YOUTUBE_CLIENT_ID/);
        }
    );
});

test("YouTube OAuth generates authorization URL with exact production client_id, redirect_uri, scopes, and state", () => {
    withEnv(
        {
            YOUTUBE_CLIENT_ID: ` "${PROD_CLIENT_ID}" `,
            YOUTUBE_CLIENT_SECRET: "unit-test-secret",
            YOUTUBE_REDIRECT_URI: ` "${PROD_REDIRECT}/" `,
            GOOGLE_CLIENT_ID: OLD_CLIENT_ID,
        },
        () => {
            assert.equal(youtubeAdapter.isConfigured(), true);
            const url = new URL(youtubeAdapter.getAuthUrl({ state: "opaque-csrf-state" }));
            assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
            assert.equal(url.searchParams.get("client_id"), PROD_CLIENT_ID);
            assert.notEqual(url.searchParams.get("client_id"), OLD_CLIENT_ID);
            assert.equal(url.searchParams.get("redirect_uri"), PROD_REDIRECT);
            assert.equal(url.searchParams.get("response_type"), "code");
            assert.equal(url.searchParams.get("access_type"), "offline");
            assert.equal(url.searchParams.get("state"), "opaque-csrf-state");
            const scope = url.searchParams.get("scope") || "";
            assert.match(scope, /youtube\.upload/);
            assert.match(scope, /youtube\.readonly/);
        }
    );
});

test("YouTube OAuth diagnostics mask client ID and never expose client secret", () => {
    withEnv(
        {
            YOUTUBE_CLIENT_ID: PROD_CLIENT_ID,
            YOUTUBE_CLIENT_SECRET: "super-sensitive-secret-value",
            YOUTUBE_REDIRECT_URI: PROD_REDIRECT,
            NODE_ENV: "production",
        },
        () => {
            const diag = getYouTubeOAuthDiagnostics();
            assert.equal(diag.status, "VALID");
            assert.equal(diag.clientIdSource, "YOUTUBE_CLIENT_ID");
            assert.equal(diag.clientSecretConfigured, true);
            assert.equal(diag.googleClientIdFallbackDisabled, true);
            assert.equal(diag.configuredRedirectUri, PROD_REDIRECT);
            assert.equal(diag.clientIdMasked, maskClientId(PROD_CLIENT_ID));
            assert.doesNotMatch(JSON.stringify(diag), /super-sensitive-secret-value/);
            assert.doesNotMatch(JSON.stringify(diag), /q4dbdjm3f0bsbqmu3r7296q4rlakll1g/);
        }
    );
});

test("old testing YouTube client ID is not hardcoded anywhere in backend source", () => {
    const root = path.resolve(import.meta.dirname, "..");
    for (const rel of [
        "integrations/youtube.adapter.js",
        "controllers/adapterOAuth.controller.js",
        "routes/youtube.routes.js",
        "index.js",
    ]) {
        const src = fs.readFileSync(path.join(root, rel), "utf8");
        assert.doesNotMatch(src, /613874811834/, `${rel} must not contain old client ID`);
    }
});
