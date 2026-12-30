import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
    parseRangeHeader,
    buildYouTubeMetadata,
    youtubeAdapter,
    YOUTUBE_CHUNK_GRANULARITY,
} from "../integrations/youtube.adapter.js";
import { buildTikTokVideoInitPayload } from "../integrations/tiktok.adapter.js";

const repoRoot = path.resolve(import.meta.dirname, "..", "..");
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), "utf8");

test("YouTube Range header parser extracts exact byte offset", () => {
    assert.equal(parseRangeHeader(null), 0);
    assert.equal(parseRangeHeader(""), 0);
    assert.equal(parseRangeHeader("bytes=0-262143"), 262144);
    assert.equal(parseRangeHeader("bytes=0-4194303"), 4194304);
});

test("YouTube metadata builder respects Made for Kids, Shorts, categoryId, and publishAt rules", () => {
    const kidsShort = buildYouTubeMetadata({
        postType: "short",
        title: "Fun Science Experiment",
        description: "Quick classroom demo",
        tags: ["science", "demo"],
        categoryId: "27",
        selfDeclaredMadeForKids: true,
        privacyStatus: "public",
    });
    assert.equal(kidsShort.isShort, true);
    assert.match(kidsShort.metadata.snippet.title, /#Shorts/);
    assert.match(kidsShort.metadata.snippet.description, /#Shorts/);
    assert.equal(kidsShort.metadata.snippet.categoryId, "27");
    assert.equal(kidsShort.metadata.status.selfDeclaredMadeForKids, true);
    assert.equal(kidsShort.metadata.status.privacyStatus, "public");
    assert.equal(kidsShort.metadata.snippet.tags[0], "Shorts");

    // When scheduled with publishAt, YouTube mandates privacyStatus="private"
    const scheduled = buildYouTubeMetadata({
        postType: "video",
        title: "Launch Keynote",
        publishAt: "2027-01-10T15:00:00.000Z",
        privacyStatus: "public",
    });
    assert.equal(scheduled.metadata.status.privacyStatus, "private");
    assert.equal(scheduled.metadata.status.publishAt, "2027-01-10T15:00:00.000Z");
    assert.equal(scheduled.metadata.status.selfDeclaredMadeForKids, false);
});

test("YouTube chunked resumable uploader splits chunks, recovers from transient failure via 308 probe, and completes", async () => {
    const totalBytes = YOUTUBE_CHUNK_GRANULARITY * 3; // 768 KB (3 x 256 KB)
    const videoBuffer = Buffer.alloc(totalBytes, 0x41);
    const seenRanges = [];
    const progressEvents = [];
    let failedOnce = false;

    const finalData = await youtubeAdapter.uploadResumableChunks({
        sessionUri: "https://upload.example.test/session/123",
        videoBuffer,
        contentType: "video/mp4",
        accessToken: "mock-token",
        chunkSize: YOUTUBE_CHUNK_GRANULARITY,
        maxRetriesPerChunk: 2,
        onProgress: (p) => progressEvents.push(p),
        httpClient: {
            uploadChunk: async ({ start, end, totalBytes: total }) => {
                seenRanges.push(`${start}-${end}/${total}`);
                if (start === YOUTUBE_CHUNK_GRANULARITY && !failedOnce) {
                    failedOnce = true;
                    const err = new Error("Simulated network reset");
                    err.code = "ECONNRESET";
                    throw err;
                }
                if (end + 1 < total) {
                    return { completed: false, uploadedBytes: end + 1 };
                }
                return { completed: true, uploadedBytes: total, data: { id: "yt_video_999" } };
            },
            probeOffset: async () => {
                // Server reports chunk 1 & 2 already acknowledged
                return { completed: false, uploadedBytes: YOUTUBE_CHUNK_GRANULARITY * 2 };
            },
        },
    });

    assert.equal(finalData?.id, "yt_video_999");
    assert.equal(seenRanges[0], `0-${YOUTUBE_CHUNK_GRANULARITY - 1}/${totalBytes}`);
    assert.equal(seenRanges[1], `${YOUTUBE_CHUNK_GRANULARITY}-${YOUTUBE_CHUNK_GRANULARITY * 2 - 1}/${totalBytes}`);
    // Resumed straight to chunk 3 after server probe acknowledged chunk 2!
    assert.equal(seenRanges[2], `${YOUTUBE_CHUNK_GRANULARITY * 2}-${totalBytes - 1}/${totalBytes}`);
    assert.equal(progressEvents[progressEvents.length - 1].percent, 100);
});

test("TikTok payload builder supports PULL_FROM_URL, FILE_UPLOAD, privacy, comment/duet/stitch, and cover timestamp", () => {
    const pull = buildTikTokVideoInitPayload(
        {
            contentText: "TikTok demo #tips",
            privacyStatus: "FOLLOWER_OF_CREATOR",
            disableComment: true,
            disableDuet: true,
            disableStitch: false,
            coverTimestampMs: 1500,
        },
        { source: "PULL_FROM_URL", mediaUrl: "https://cdn.example.com/clip.mp4" }
    );
    assert.equal(pull.post_info.privacy_level, "FOLLOWER_OF_CREATOR");
    assert.equal(pull.post_info.disable_comment, true);
    assert.equal(pull.post_info.disable_duet, true);
    assert.equal(pull.post_info.disable_stitch, false);
    assert.equal(pull.post_info.video_cover_timestamp_ms, 1500);
    assert.equal(pull.source_info.source, "PULL_FROM_URL");

    const fileUp = buildTikTokVideoInitPayload(
        { contentText: "Uploaded clip", privacyStatus: "public" },
        { source: "FILE_UPLOAD", videoSize: 12 * 1024 * 1024, chunkSize: 6 * 1024 * 1024 }
    );
    assert.equal(fileUp.source_info.source, "FILE_UPLOAD");
    assert.equal(fileUp.source_info.video_size, 12 * 1024 * 1024);
    assert.equal(fileUp.source_info.chunk_size, 6 * 1024 * 1024);
    assert.equal(fileUp.source_info.total_chunk_count, 2);
});

test("upload routes are mounted and Composer supports isolated per-platform drafts & resumable uploads", () => {
    const idx = read("backend/index.js");
    const uploadRoutes = read("backend/routes/upload.routes.js");
    const composer = read("apps/web/src/pages/dashboard/Composer.tsx");

    assert.match(idx, /app\.use\("\/api\/uploads",\s*uploadRoutes\)/);
    assert.match(uploadRoutes, /\/cloudinary\/sign/);
    assert.match(uploadRoutes, /\/sessions\/:id\/chunk/);
    assert.match(uploadRoutes, /\/youtube\/playlists/);

    assert.match(composer, /CORE_COMPOSER_PLATFORMS/);
    assert.match(composer, /uploadVideoResumable/);
    assert.match(composer, /uploadMediaDirectToCloudinary/);
    assert.match(composer, /ComposerPlatformPreview/);
    assert.match(composer, /ComposerSeoPanel/);
    assert.match(composer, /selfDeclaredMadeForKids/);
    assert.match(composer, /disableDuet/);
    assert.match(composer, /disableStitch/);
    assert.match(composer, /shareToFeed/);
    assert.doesNotMatch(composer, /catch\s*\{\s*\}\s*;/);
});
