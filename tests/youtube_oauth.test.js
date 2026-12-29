import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import axios from "axios";
import { youtubeAdapter, getYouTubeOAuthConfig, getYouTubeOAuthDiagnostics, maskClientId } from "../integrations/youtube.adapter.js";
import { encrypt, decrypt } from "../utils/encryption.js";

const PROD_CLIENT_ID = "991447824013-q4dbdjm3f0bsbqmu3r7296q4rlakll1g.apps.googleusercontent.com";
const OLD_CLIENT_ID = "613874811834-u389blcp3omv5d08cuvlsqoosnbc12ft.apps.googleusercontent.com";
const PROD_REDIRECT = "https://www.socialsync.developersphere.dev/api/social/youtube/callback";

async function withEnv(vars, fn) {
    const prev = {};
    for (const k of Object.keys(vars)) {
        prev[k] = process.env[k];
        if (vars[k] === undefined) delete process.env[k];
        else process.env[k] = vars[k];
    }
    try {
        return await fn();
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

test("YouTube ensureValidAccessToken refreshes expired token and persists encrypted token", async () => {
    const origPost = axios.post;
    let savedCount = 0;
    axios.post = async (url) => {
        assert.match(String(url), /oauth2\.googleapis\.com\/token/);
        return {
            data: {
                access_token: "fresh-yt-access-token",
                expires_in: 3600,
            },
        };
    };

    try {
        await withEnv(
            {
                YOUTUBE_CLIENT_ID: PROD_CLIENT_ID,
                YOUTUBE_CLIENT_SECRET: "unit-test-secret",
                YOUTUBE_REDIRECT_URI: PROD_REDIRECT,
                ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
            },
            async () => {
                const account = {
                    encryptedAccessToken: encrypt("stale-yt-access-token"),
                    encryptedRefreshToken: encrypt("valid-yt-refresh-token"),
                    tokenExpiresAt: new Date(Date.now() - 60_000),
                    async updateOne() {
                        savedCount += 1;
                    },
                };

                const token = await youtubeAdapter.ensureValidAccessToken(account);
                assert.equal(token, "fresh-yt-access-token");
                assert.equal(savedCount, 1);
                assert.equal(decrypt(account.encryptedAccessToken), "fresh-yt-access-token");
                assert.ok(account.tokenExpiresAt.getTime() > Date.now());
            }
        );
    } finally {
        axios.post = origPost;
    }
});

test("YouTube publish formats Shorts and Long Videos correctly", async () => {
    const origPost = axios.post;
    const origPut = axios.put;
    const recordedMetadata = [];

    axios.post = async (url, body) => {
        const u = String(url);
        if (u.includes("upload/youtube/v3/videos")) {
            recordedMetadata.push(body);
            return {
                headers: { location: "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=abc" },
                data: {},
            };
        }
        throw new Error(`Unexpected axios.post: ${u}`);
    };

    axios.put = async (url) => {
        const u = String(url);
        if (u.includes("upload_id=abc")) {
            return {
                data: { id: recordedMetadata.length === 1 ? "short123" : "long456" },
            };
        }
        throw new Error(`Unexpected axios.put: ${u}`);
    };

    try {
        await withEnv(
            {
                YOUTUBE_CLIENT_ID: PROD_CLIENT_ID,
                YOUTUBE_CLIENT_SECRET: "unit-test-secret",
                YOUTUBE_REDIRECT_URI: PROD_REDIRECT,
            },
            async () => {
                const account = {
                    accessToken: "valid-token",
                    tokenExpiresAt: new Date(Date.now() + 3600_000),
                    async save() {},
                };

                const shortRes = await youtubeAdapter.publish({
                    account,
                    accessToken: "valid-token",
                    post: {
                        postType: "SHORT",
                        title: "Quick AI Tip",
                        contentText: "Save hours every week",
                        tags: ["ai", "productivity"],
                        videoBuffer: Buffer.from("fake-mp4-data"),
                        videoMimeType: "video/mp4",
                    },
                });
                assert.equal(shortRes.id, "short123");
                assert.equal(shortRes.url, "https://www.youtube.com/shorts/short123");
                assert.match(recordedMetadata[0].snippet.title, /#Shorts/);
                assert.match(recordedMetadata[0].snippet.description, /#Shorts/);
                assert.ok(recordedMetadata[0].snippet.tags.includes("Shorts"));
                assert.equal(recordedMetadata[0].status.privacyStatus, "public");

                const futureIso = new Date(Date.now() + 86400_000).toISOString();
                const longRes = await youtubeAdapter.publish({
                    account,
                    accessToken: "valid-token",
                    post: {
                        postType: "VIDEO",
                        title: "Full SaaS Walkthrough",
                        contentText: "Deep dive into Cortex AI",
                        tags: ["saas"],
                        privacyStatus: "public",
                        publishAt: futureIso,
                        videoBuffer: Buffer.from("fake-mp4-data"),
                        videoMimeType: "video/mp4",
                    },
                });
                assert.equal(longRes.id, "long456");
                assert.equal(longRes.url, "https://www.youtube.com/watch?v=long456");
                assert.doesNotMatch(recordedMetadata[1].snippet.title, /#Shorts/);
                assert.equal(recordedMetadata[1].status.privacyStatus, "private");
                assert.equal(recordedMetadata[1].status.publishAt, futureIso);
            }
        );
    } finally {
        axios.post = origPost;
        axios.put = origPut;
    }
});

test("YouTube publish uploads custom thumbnail and handles thumbnail errors gracefully", async () => {
    const origPost = axios.post;
    const origPut = axios.put;
    let thumbCallUrl = "";

    axios.post = async (url) => {
        const u = String(url);
        if (u.includes("upload/youtube/v3/videos")) {
            return {
                headers: { location: "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=thumb_test" },
                data: {},
            };
        }
        if (u.includes("upload/youtube/v3/thumbnails/set")) {
            thumbCallUrl = u;
            return {
                data: { items: [{ high: { url: "https://i.ytimg.com/vi/vid789/hqdefault.jpg" } }] },
            };
        }
        throw new Error(`Unexpected axios.post: ${u}`);
    };

    axios.put = async () => ({ data: { id: "vid789" } });

    try {
        await withEnv(
            {
                YOUTUBE_CLIENT_ID: PROD_CLIENT_ID,
                YOUTUBE_CLIENT_SECRET: "unit-test-secret",
                YOUTUBE_REDIRECT_URI: PROD_REDIRECT,
            },
            async () => {
                const account = {
                    accessToken: "valid-token",
                    tokenExpiresAt: new Date(Date.now() + 3600_000),
                    async save() {},
                };

                const res = await youtubeAdapter.publish({
                    account,
                    accessToken: "valid-token",
                    post: {
                        postType: "VIDEO",
                        title: "Video With Thumbnail",
                        contentText: "Description",
                        videoBuffer: Buffer.from("fake-mp4-data"),
                        videoMimeType: "video/mp4",
                        thumbnailBuffer: Buffer.from("fake-jpeg-data"),
                        thumbnailContentType: "image/jpeg",
                    },
                });
                assert.equal(res.id, "vid789");
                assert.match(thumbCallUrl, /thumbnails\/set\?videoId=vid789/);
                assert.equal(res.thumbnailSet, true);
                assert.equal(res.thumbnailUrl, "https://i.ytimg.com/vi/vid789/hqdefault.jpg");

                // Simulate 403 error from YouTube on thumbnail upload (e.g., unverified channel)
                axios.post = async (url) => {
                    const u = String(url);
                    if (u.includes("upload/youtube/v3/videos")) {
                        return {
                            headers: { location: "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=thumb_test2" },
                            data: {},
                        };
                    }
                    if (u.includes("upload/youtube/v3/thumbnails/set")) {
                        const err = new Error("Forbidden");
                        err.response = { status: 403, data: { error: { message: "Channel must be verified to upload custom thumbnails." } } };
                        throw err;
                    }
                    throw new Error(`Unexpected axios.post: ${u}`);
                };

                const resWarn = await youtubeAdapter.publish({
                    account,
                    accessToken: "valid-token",
                    post: {
                        postType: "VIDEO",
                        title: "Video With Rejected Thumbnail",
                        contentText: "Description",
                        videoBuffer: Buffer.from("fake-mp4-data"),
                        thumbnailBuffer: Buffer.from("fake-jpeg-data"),
                        thumbnailContentType: "image/jpeg",
                    },
                });
                assert.equal(resWarn.id, "vid789");
                assert.equal(resWarn.thumbnailSet, false);
                assert.match(resWarn.thumbnailError, /verified/i);
            }
        );
    } finally {
        axios.post = origPost;
        axios.put = origPut;
    }
});
