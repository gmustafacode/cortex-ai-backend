import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { createApp } from "../index.js";
import {
    getPlatformAccessDirectory,
    findPlatformDirectoryEntry,
    findForbiddenSecretField,
} from "../integrations/platformDirectory.catalog.js";
import PlatformAccessRequest, { ACCESS_REQUEST_STATUSES } from "../models/platformAccessRequest.model.js";
import Notification from "../models/notification.model.js";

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

test("Platform directory exposes Meta, Google, and major Ad providers with honest shared-API distinctions", () => {
    const all = getPlatformAccessDirectory();
    for (const key of [
        "facebook",
        "instagram",
        "messenger",
        "whatsapp_business",
        "threads",
        "google_ads",
        "youtube_ads",
        "google_conversions",
        "tiktok_ads",
        "linkedin_ads",
        "x_ads",
        "pinterest_ads",
        "snapchat_ads",
        "microsoft_ads",
        "reddit_ads",
    ]) {
        const found = findPlatformDirectoryEntry(key);
        assert.ok(found, `Missing directory entry for ${key}`);
        assert.ok(found.sharedApiNote.length > 20, `Missing sharedApiNote for ${key}`);
    }

    const googleSearch = getPlatformAccessDirectory("google");
    assert.ok(googleSearch.some((p) => p.key === "google_ads"));
    assert.ok(googleSearch.some((p) => p.key === "youtube_ads"));
    assert.ok(googleSearch.some((p) => p.key === "google_conversions"));
});

test("findForbiddenSecretField blocks passwords, OTPs, recovery codes, private keys, and access tokens", () => {
    assert.equal(findForbiddenSecretField({ applicant: { fullName: "Alice" } }), null);
    assert.equal(findForbiddenSecretField({ password: "secret" }), "password");
    assert.equal(findForbiddenSecretField({ nested: { otpCode: "123456" } }), "nested.otpCode");
    assert.equal(findForbiddenSecretField({ platformDetails: { accessToken: "ya29..." } }), "platformDetails.accessToken");
    assert.equal(findForbiddenSecretField({ items: [{ privateKey: "-----BEGIN" }] }), "items[0].privateKey");
});

test("PlatformAccessRequest model separates 9 access dimensions and supports partial multi-platform statuses", () => {
    for (const st of [
        "pending",
        "needs_info",
        "approved",
        "rejected",
        "invitation_sent",
        "awaiting_acceptance",
        "external_review_pending",
        "completed",
    ]) {
        assert.ok(ACCESS_REQUEST_STATUSES.includes(st), `Missing status ${st}`);
    }

    const dims = [
        "accessDimensions.cortexInternalApproval",
        "accessDimensions.externalTesterInvitationSent",
        "accessDimensions.externalTesterInvitationAccepted",
        "accessDimensions.developerAppAccess",
        "accessDimensions.permissionApproval",
        "accessDimensions.businessVerification",
        "accessDimensions.platformAppReview",
        "accessDimensions.productionAccess",
        "accessDimensions.adAccountAuthorization",
    ];
    for (const p of dims) {
        assert.ok(PlatformAccessRequest.schema.path(p), `Missing dimension path ${p}`);
    }

    assert.ok(Notification.schema.path("type").options.enum.includes("platform_access_update"));
});

test("Workspace and Super Admin platform-access endpoints fail closed when unauthenticated", async () => {
    const app = createApp();
    const server = app.listen(0);
    const port = server.address().port;

    try {
        const dirRes = await httpJson(port, "GET", "/api/platform-access/directory");
        assert.equal(dirRes.status, 401);

        const reqListRes = await httpJson(port, "GET", "/api/platform-access/requests");
        assert.equal(reqListRes.status, 401);

        const submitRes = await httpJson(port, "POST", "/api/platform-access/requests", { platform: "google_ads" });
        assert.equal(submitRes.status, 401);

        const adminListRes = await httpJson(port, "GET", "/api/super-admin/platform-access/requests");
        assert.equal(adminListRes.status, 401);

        const adminReviewRes = await httpJson(port, "PATCH", "/api/super-admin/platform-access/requests/123/review", {
            status: "approved",
        });
        assert.equal(adminReviewRes.status, 401);

        const inviteRes = await httpJson(
            port,
            "POST",
            "/api/super-admin/platform-access/requests/123/external-invitation",
            { mode: "manual_verified" }
        );
        assert.equal(inviteRes.status, 401);
    } finally {
        server.close();
    }
});
