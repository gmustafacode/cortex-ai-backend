import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
    isValidTimeZone,
    normalizeTimeZone,
    getLocalDateTimeParts,
    getUtcOffsetLabel,
    zonedLocalToUtc,
    parseScheduledDateTime,
} from "../utils/timezone.js";
import {
    getPlatformLabel,
    normalizePlatformId,
    buildPlatformPostUrl,
    mapTikTokPrivacy,
    validatePlatformPostPayload,
} from "../utils/platformCatalog.js";

const backendRoot = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(backendRoot, "..");
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), "utf8");

test("timezone validation and normalization reject invalid IDs safely", () => {
    assert.equal(isValidTimeZone("Asia/Karachi"), true);
    assert.equal(isValidTimeZone("America/New_York"), true);
    assert.equal(isValidTimeZone("Europe/London"), true);
    assert.equal(isValidTimeZone("UTC"), true);
    assert.equal(isValidTimeZone("Invalid/Zone_XYZ"), false);
    assert.equal(isValidTimeZone(""), false);
    assert.equal(normalizeTimeZone("Invalid/Zone", "UTC"), "UTC");
    assert.equal(normalizeTimeZone("Asia/Karachi"), "Asia/Karachi");
});

test("Pakistan 8:00 PM (Asia/Karachi, UTC+5) converts to exact UTC 15:00 instant", () => {
    const { utcDate, timeZone, adjustedFromDstGap } = zonedLocalToUtc("2026-12-30T20:00", "Asia/Karachi");
    assert.equal(timeZone, "Asia/Karachi");
    assert.equal(adjustedFromDstGap, false);
    assert.equal(utcDate.toISOString(), "2026-12-30T15:00:00.000Z");

    const back = getLocalDateTimeParts(utcDate, "Asia/Karachi");
    assert.equal(back.date, "2026-12-30");
    assert.equal(back.time, "20:00");
    assert.equal(getUtcOffsetLabel(utcDate, "Asia/Karachi"), "UTC+05:00");
});

test("DST transitions in America/New_York handle winter EST (UTC-5) and summer EDT (UTC-4)", () => {
    const winter = zonedLocalToUtc("2026-01-15T10:00", "America/New_York");
    assert.equal(winter.utcDate.toISOString(), "2026-01-15T15:00:00.000Z");
    assert.equal(getUtcOffsetLabel(winter.utcDate, "America/New_York"), "UTC-05:00");

    const summer = zonedLocalToUtc("2026-07-15T10:00", "America/New_York");
    assert.equal(summer.utcDate.toISOString(), "2026-07-15T14:00:00.000Z");
    assert.equal(getUtcOffsetLabel(summer.utcDate, "America/New_York"), "UTC-04:00");

    // Non-existent spring-forward gap time (2026-03-08 02:30 in New York)
    const gap = zonedLocalToUtc("2026-03-08T02:30", "America/New_York");
    assert.equal(gap.adjustedFromDstGap, true);
    assert.throws(
        () => parseScheduledDateTime("2026-03-08T02:30", "America/New_York", { rejectDstGap: true }),
        /Daylight Saving Time/
    );
});

test("explicit ISO offsets are preserved without double-shifting", () => {
    const res = zonedLocalToUtc("2026-12-30T20:00:00+05:00", "America/New_York");
    assert.equal(res.utcDate.toISOString(), "2026-12-30T15:00:00.000Z");
    assert.equal(res.hasExplicitOffset, true);
});

test("invalid calendar dates like Feb 30 are rejected", () => {
    assert.throws(() => zonedLocalToUtc("2026-02-30T12:00", "UTC"), /does not exist/);
});

test("platform catalog resolves exact labels and URLs without LinkedIn defaults", () => {
    assert.equal(normalizePlatformId("twitter"), "x");
    assert.equal(normalizePlatformId("yt"), "youtube");
    assert.equal(getPlatformLabel("youtube"), "YouTube");
    assert.equal(getPlatformLabel("tiktok"), "TikTok");
    assert.equal(getPlatformLabel("instagram"), "Instagram");
    assert.equal(getPlatformLabel("facebook"), "Facebook");
    assert.equal(getPlatformLabel("linkedin"), "LinkedIn");
    assert.equal(getPlatformLabel(""), "Unspecified Platform");

    assert.equal(
        buildPlatformPostUrl("youtube", "abc123", { isShort: false }),
        "https://www.youtube.com/watch?v=abc123"
    );
    assert.equal(
        buildPlatformPostUrl("youtube", "xyz789", { isShort: true }),
        "https://www.youtube.com/shorts/xyz789"
    );
    assert.equal(
        buildPlatformPostUrl("facebook", "12345_67890"),
        "https://www.facebook.com/12345_67890"
    );
    assert.equal(
        buildPlatformPostUrl("linkedin", "urn:li:share:999"),
        "https://www.linkedin.com/feed/update/urn:li:share:999"
    );
    assert.equal(buildPlatformPostUrl("instagram", "1784140000"), null);
    assert.equal(buildPlatformPostUrl("tiktok", "v_pub_url~v2.123"), null);
});

test("TikTok privacy mapping supports all official levels", () => {
    assert.equal(mapTikTokPrivacy("public"), "PUBLIC_TO_EVERYONE");
    assert.equal(mapTikTokPrivacy("PUBLIC_TO_EVERYONE"), "PUBLIC_TO_EVERYONE");
    assert.equal(mapTikTokPrivacy("friends"), "MUTUAL_FOLLOW_FRIENDS");
    assert.equal(mapTikTokPrivacy("followers"), "FOLLOWER_OF_CREATOR");
    assert.equal(mapTikTokPrivacy("private"), "SELF_ONLY");
});

test("platform payload validator enforces platform-specific rules", () => {
    const ytNoVideo = validatePlatformPostPayload("youtube", { postType: "video", title: "Test Video" });
    assert.equal(ytNoVideo.valid, false);
    assert.match(ytNoVideo.errors.join(" "), /requires a video/i);

    const ytValid = validatePlatformPostPayload("youtube", {
        postType: "short",
        title: "Quick Tip",
        mediaUrls: ["https://cdn.example.com/v.mp4"],
    });
    assert.equal(ytValid.valid, true);

    const igBadCarousel = validatePlatformPostPayload("instagram", {
        postType: "carousel",
        mediaUrls: ["https://cdn.example.com/1.jpg"],
    });
    assert.equal(igBadCarousel.valid, false);
    assert.match(igBadCarousel.errors.join(" "), /2 and 10/);

    const xTooLong = validatePlatformPostPayload("x", {
        contentText: "a".repeat(290),
    });
    assert.equal(xTooLong.valid, false);
    assert.match(xTooLong.errors.join(" "), /280/);

    const liDocMissing = validatePlatformPostPayload("linkedin", {
        postType: "document",
        contentText: "Deck summary",
    });
    assert.equal(liDocMissing.valid, false);
    assert.match(liDocMissing.errors.join(" "), /PDF\/document/);
});

test("Queue.tsx has zero hardcoded LinkedIn fallback labels or URLs", () => {
    const queueSrc = read("apps/web/src/pages/dashboard/Queue.tsx");
    assert.doesNotMatch(queueSrc, /View on LinkedIn/);
    assert.doesNotMatch(queueSrc, /linkedin\.com\/feed\/update/);
    assert.doesNotMatch(queueSrc, /across LinkedIn and connected platforms/);
    assert.match(queueSrc, /getPublicationLabel/);
    assert.match(queueSrc, /getPlatformPostUrl/);
    assert.match(queueSrc, /formatInTimeZone/);
    assert.match(queueSrc, /Reschedule/);
    assert.match(queueSrc, /Logs/);
});

test("Connect.tsx has full dark-mode classes and distinct PlatformIcon", () => {
    const connectSrc = read("apps/web/src/pages/dashboard/Connect.tsx");
    assert.match(connectSrc, /dark:border-blue-500/);
    assert.match(connectSrc, /dark:border-pink-500/);
    assert.match(connectSrc, /dark:border-red-500/);
    assert.match(connectSrc, /dark:border-sky-500/);
    assert.match(connectSrc, /PlatformIcon/);
    assert.doesNotMatch(connectSrc, /icon: Globe/);
});

test("post.controller.js and posting.service.js eliminate silent LinkedIn defaults and keep status fidelity", () => {
    const postCtrl = read("backend/controllers/post.controller.js");
    const pubSvc = read("backend/services/posting.service.js");
    assert.doesNotMatch(postCtrl, /platform:\s*"linkedin"/);
    assert.doesNotMatch(postCtrl, /status:\s*p\.status === "published" \? "published" : "scheduled"/);
    assert.match(postCtrl, /postId:\s*mainPost\._id/);
    assert.match(postCtrl, /ALREADY_PUBLISHED/);
    assert.doesNotMatch(pubSvc, /post\.platform \|\| "linkedin"/);
    assert.match(pubSvc, /PLATFORM_REQUIRED/);
});

test("preference.controller.js whitelists fields and media.controller.js scopes temp cleanup", () => {
    const prefCtrl = read("backend/controllers/preference.controller.js");
    const mediaCtrl = read("backend/controllers/media.controller.js");
    assert.match(prefCtrl, /ALLOWED_PREF_FIELDS/);
    assert.match(prefCtrl, /isValidTimeZone/);
    assert.match(mediaCtrl, /socialsync_temp\//);
});
