import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import UploadSession from "../models/uploadSession.model.js";
import SocialAccount from "../models/socialAccount.model.js";
import Post from "../models/post.model.js";
import { generateSignedUploadParams, deleteTemporaryMedia } from "../services/cloudinary.service.js";
import { youtubeAdapter, YOUTUBE_CHUNK_GRANULARITY } from "../integrations/youtube.adapter.js";
import { tiktokAdapter } from "../integrations/tiktok.adapter.js";
import { resolveAccountAccessToken } from "../integrations/adapter.interface.js";
import { buildPlatformPostUrl } from "../utils/platformCatalog.js";
import { parseScheduledDateTime, isValidTimeZone } from "../utils/timezone.js";
import { consumeQuota } from "../services/quota.service.js";

const router = express.Router();

const DEFAULT_CLIENT_CHUNK_SIZE = 2 * 1024 * 1024; // 2 MB (multiple of 256 KB, safely under Vercel 4.5 MB body cap)
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB

const ALLOWED_EXTENSIONS_MIME = new Set([
    "video/mp4",
    "video/quicktime",
    "video/webm",
    "video/x-msvideo",
    "video/x-matroska",
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/gif",
    "application/pdf",
]);

// POST /api/uploads/cloudinary/sign — Direct browser-to-Cloudinary signed upload (bypasses serverless body cap)
router.post("/cloudinary/sign", authMiddleware, authorizePermissions(PERMISSIONS.content.create), async (req, res) => {
    try {
        const resourceTypeRaw = String(req.body?.resourceType || "auto").toLowerCase();
        const resourceType = ["image", "video", "raw", "auto"].includes(resourceTypeRaw) ? resourceTypeRaw : "auto";
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const folder = `socialsync_temp/${ownerId}`;

        const signed = generateSignedUploadParams({ folder, resourceType });
        return res.json({ success: true, ...signed });
    } catch (err) {
        return res.status(err.status || 500).json({ success: false, message: err.message });
    }
});

// GET /api/uploads/youtube/playlists — Fetch connected YouTube playlists
router.get("/youtube/playlists", authMiddleware, authorizePermissions(PERMISSIONS.content.read), async (req, res) => {
    try {
        const account = await SocialAccount.findOne({
            userId: { $in: [String(req.userId), req.userId] },
            platform: "youtube",
            isConnected: true,
        }).sort({ updatedAt: -1 });
        if (!account) return res.json({ success: true, playlists: [], warning: "No YouTube channel connected." });

        const token = await youtubeAdapter.ensureValidAccessToken(account);
        const playlists = await youtubeAdapter.getPlaylists(token);
        return res.json({ success: true, playlists });
    } catch (err) {
        return res.json({ success: true, playlists: [], warning: err.message });
    }
});

// GET /api/uploads/sessions — List recent upload sessions for resumability
router.get("/sessions", authMiddleware, authorizePermissions(PERMISSIONS.content.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const sessions = await UploadSession.find({ workspaceOwnerId: ownerId })
            .sort({ updatedAt: -1 })
            .limit(20)
            .select("-providerSessionUri")
            .lean();
        return res.json({ success: true, sessions });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// POST /api/uploads/sessions — Initialize or resume a persisted chunked upload session with dedupe
router.post("/sessions", authMiddleware, authorizePermissions(PERMISSIONS.content.create), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const platform = String(req.body?.platform || "cloudinary").toLowerCase().trim();
        const fileName = String(req.body?.fileName || "upload.mp4").trim();
        const mimeType = String(req.body?.mimeType || "video/mp4").trim();
        const totalBytes = Number(req.body?.totalBytes || 0);
        const fingerprint = String(req.body?.fingerprint || `${fileName}:${totalBytes}:${mimeType}`).trim();
        const metadata = req.body?.metadata && typeof req.body.metadata === "object" ? req.body.metadata : {};

        if (!totalBytes || totalBytes <= 0) {
            return res.status(400).json({ success: false, message: "totalBytes must be a positive number." });
        }
        if (totalBytes > MAX_UPLOAD_BYTES) {
            return res.status(400).json({ success: false, message: "File exceeds maximum supported upload size (2 GB)." });
        }
        if (mimeType && !ALLOWED_EXTENSIONS_MIME.has(mimeType) && !mimeType.startsWith("video/") && !mimeType.startsWith("image/")) {
            return res.status(400).json({ success: false, message: `Unsupported file MIME type: ${mimeType}` });
        }

        // Duplicate upload prevention: reuse active or recently completed session for same fingerprint
        if (!req.body?.forceNew) {
            const existing = await UploadSession.findOne({
                workspaceOwnerId: ownerId,
                platform,
                fingerprint,
                status: { $in: ["initiated", "uploading", "completed"] },
                expiresAt: { $gt: new Date() },
            }).sort({ updatedAt: -1 });

            if (existing) {
                if (existing.status === "completed") {
                    return res.status(200).json({
                        success: true,
                        duplicateFound: true,
                        sessionId: String(existing._id),
                        status: existing.status,
                        uploadedBytes: existing.totalBytes,
                        totalBytes: existing.totalBytes,
                        chunkSize: existing.chunkSize,
                        externalId: existing.externalId,
                        assetUrl: existing.assetUrl,
                        resultUrl: buildPlatformPostUrl(existing.platform, existing.externalId, {
                            isShort: Boolean(existing.metadata?.isShort),
                        }),
                    });
                }

                // Active resumable YouTube session — probe exact acknowledged offset from Google
                if (existing.provider === "youtube" && existing.providerSessionUri) {
                    const account = await SocialAccount.findOne({
                        userId: { $in: [String(req.userId), req.userId] },
                        platform: "youtube",
                        isConnected: true,
                    }).sort({ updatedAt: -1 });
                    if (account) {
                        try {
                            const token = await youtubeAdapter.ensureValidAccessToken(account);
                            const probe = await youtubeAdapter.probeResumableOffset({
                                sessionUri: existing.providerSessionUri,
                                totalBytes: existing.totalBytes,
                                accessToken: token,
                            });
                            existing.uploadedBytes = probe.uploadedBytes;
                            if (probe.completed) {
                                existing.status = "completed";
                                existing.externalId = probe.data?.id || existing.externalId;
                            }
                            await existing.save();
                            return res.status(200).json({
                                success: true,
                                resumed: true,
                                sessionId: String(existing._id),
                                status: existing.status,
                                uploadedBytes: existing.uploadedBytes,
                                totalBytes: existing.totalBytes,
                                chunkSize: existing.chunkSize,
                                externalId: existing.externalId,
                            });
                        } catch {
                            existing.status = "expired";
                            await existing.save();
                        }
                    }
                }
            }
        }

        const chunkSize = Math.max(
            YOUTUBE_CHUNK_GRANULARITY,
            Math.min(DEFAULT_CLIENT_CHUNK_SIZE, Math.ceil(totalBytes / YOUTUBE_CHUNK_GRANULARITY) * YOUTUBE_CHUNK_GRANULARITY)
        );

        if (platform === "youtube") {
            const account = await SocialAccount.findOne({
                userId: { $in: [String(req.userId), req.userId] },
                platform: "youtube",
                isConnected: true,
            }).sort({ updatedAt: -1 });
            if (!account) {
                return res.status(404).json({
                    success: false,
                    code: "ACCOUNT_NOT_CONNECTED",
                    message: "No YouTube channel connected. Connect YouTube first from Connect Platforms.",
                });
            }

            let publishAtIso = null;
            if (metadata.publishAt) {
                const tz = metadata.timezone && isValidTimeZone(metadata.timezone) ? metadata.timezone : "UTC";
                publishAtIso = parseScheduledDateTime(metadata.publishAt, tz).utcDate.toISOString();
            }

            const ytPostPayload = {
                title: metadata.title || fileName.replace(/\.[^.]+$/, ""),
                description: metadata.description || metadata.contentText || "",
                tags: Array.isArray(metadata.tags) ? metadata.tags : [],
                categoryId: metadata.categoryId || "22",
                privacyStatus: metadata.privacyStatus || "public",
                selfDeclaredMadeForKids: Boolean(metadata.selfDeclaredMadeForKids),
                isShort: Boolean(metadata.isShort),
                publishAt: publishAtIso,
            };

            const ytInit = await youtubeAdapter.initResumableSession({
                account,
                post: ytPostPayload,
                totalBytes,
                contentType: mimeType || "video/mp4",
            });

            const session = await UploadSession.create({
                userId: req.userId,
                workspaceOwnerId: ownerId,
                platform: "youtube",
                provider: "youtube",
                fileName,
                mimeType: mimeType || "video/mp4",
                totalBytes,
                uploadedBytes: 0,
                chunkSize,
                fingerprint,
                status: "uploading",
                providerSessionUri: ytInit.sessionUri,
                metadata: { ...metadata, isShort: ytInit.isShort, privacyStatus: ytInit.privacyStatus },
            });

            return res.status(201).json({
                success: true,
                sessionId: String(session._id),
                provider: "youtube",
                status: session.status,
                uploadedBytes: 0,
                totalBytes,
                chunkSize,
                isShort: ytInit.isShort,
                privacyStatus: ytInit.privacyStatus,
            });
        }

        if (platform === "tiktok") {
            const account = await SocialAccount.findOne({
                userId: { $in: [String(req.userId), req.userId] },
                platform: "tiktok",
                isConnected: true,
            }).sort({ updatedAt: -1 });
            if (!account) {
                return res.status(404).json({
                    success: false,
                    code: "ACCOUNT_NOT_CONNECTED",
                    message: "No TikTok account connected. Connect TikTok first from Connect Platforms.",
                });
            }
            const ttInit = await tiktokAdapter.initFileUpload({
                account,
                post: metadata,
                totalBytes,
                chunkSize: Math.max(5 * 1024 * 1024, chunkSize),
            });
            const session = await UploadSession.create({
                userId: req.userId,
                workspaceOwnerId: ownerId,
                platform: "tiktok",
                provider: "tiktok",
                fileName,
                mimeType: mimeType || "video/mp4",
                totalBytes,
                uploadedBytes: 0,
                chunkSize: ttInit.chunkSize,
                fingerprint,
                status: "uploading",
                providerSessionUri: ttInit.uploadUrl,
                externalId: ttInit.publishId,
                metadata,
            });
            return res.status(201).json({
                success: true,
                sessionId: String(session._id),
                provider: "tiktok",
                status: session.status,
                uploadedBytes: 0,
                totalBytes,
                chunkSize: ttInit.chunkSize,
                externalId: ttInit.publishId,
            });
        }

        // Default: direct signed Cloudinary upload session
        const resourceType = mimeType.startsWith("video/") ? "video" : mimeType.startsWith("image/") ? "image" : "raw";
        const signed = generateSignedUploadParams({
            folder: `socialsync_temp/${ownerId}`,
            resourceType,
        });
        const session = await UploadSession.create({
            userId: req.userId,
            workspaceOwnerId: ownerId,
            platform,
            provider: "cloudinary",
            fileName,
            mimeType,
            totalBytes,
            uploadedBytes: 0,
            chunkSize,
            fingerprint,
            status: "initiated",
            tempAssetResourceType: resourceType,
            metadata,
        });

        return res.status(201).json({
            success: true,
            sessionId: String(session._id),
            provider: "cloudinary",
            status: session.status,
            cloudinary: signed,
        });
    } catch (err) {
        return res.status(err.status || 500).json({
            success: false,
            code: err.code || "UPLOAD_SESSION_ERROR",
            message: err.message,
        });
    }
});

// GET /api/uploads/sessions/:id — Probe real server byte offset for resumable recovery
router.get("/sessions/:id", authMiddleware, authorizePermissions(PERMISSIONS.content.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const session = await UploadSession.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!session) return res.status(404).json({ success: false, message: "Upload session not found." });

        if (session.provider === "youtube" && session.status === "uploading" && session.providerSessionUri) {
            const account = await SocialAccount.findOne({
                userId: { $in: [String(req.userId), req.userId] },
                platform: "youtube",
                isConnected: true,
            }).sort({ updatedAt: -1 });
            if (account) {
                try {
                    const token = await youtubeAdapter.ensureValidAccessToken(account);
                    const probe = await youtubeAdapter.probeResumableOffset({
                        sessionUri: session.providerSessionUri,
                        totalBytes: session.totalBytes,
                        accessToken: token,
                    });
                    session.uploadedBytes = probe.uploadedBytes;
                    if (probe.completed) {
                        session.status = "completed";
                        session.externalId = probe.data?.id || session.externalId;
                    }
                    await session.save();
                } catch (probeErr) {
                    if (probeErr?.code === "UPLOAD_SESSION_EXPIRED") {
                        session.status = "expired";
                        session.lastError = probeErr.message;
                        await session.save();
                    }
                }
            }
        }

        return res.json({
            success: true,
            sessionId: String(session._id),
            platform: session.platform,
            provider: session.provider,
            status: session.status,
            uploadedBytes: session.uploadedBytes,
            totalBytes: session.totalBytes,
            chunkSize: session.chunkSize,
            externalId: session.externalId,
            assetUrl: session.assetUrl,
            lastError: session.lastError,
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// PUT /api/uploads/sessions/:id/chunk — Proxy a single binary chunk safely below serverless payload caps
router.put(
    "/sessions/:id/chunk",
    authMiddleware,
    authorizePermissions(PERMISSIONS.content.create),
    express.raw({ type: "application/octet-stream", limit: "4mb" }),
    async (req, res) => {
        try {
            const ownerId = resolveWorkspaceOwnerId(req.user);
            const session = await UploadSession.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
            if (!session) return res.status(404).json({ success: false, message: "Upload session not found." });
            if (session.status === "completed") {
                return res.json({
                    success: true,
                    completed: true,
                    uploadedBytes: session.totalBytes,
                    totalBytes: session.totalBytes,
                    externalId: session.externalId,
                });
            }
            if (!session.providerSessionUri) {
                return res.status(400).json({ success: false, message: "Upload session has no provider upload URL." });
            }

            const chunk = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || []);
            if (chunk.length === 0) {
                return res.status(400).json({ success: false, message: "Chunk body is empty." });
            }

            const rangeHeader = req.headers["content-range"] || "";
            const match = String(rangeHeader).match(/^bytes (\d+)-(\d+)\/(\d+)$/i);
            const start = match ? Number(match[1]) : session.uploadedBytes;
            const end = match ? Number(match[2]) : (start + chunk.length - 1);
            const total = match ? Number(match[3]) : session.totalBytes;

            if (session.provider === "youtube") {
                const account = await SocialAccount.findOne({
                    userId: { $in: [String(req.userId), req.userId] },
                    platform: "youtube",
                    isConnected: true,
                }).sort({ updatedAt: -1 });
                if (!account) {
                    return res.status(401).json({ success: false, code: "ACCOUNT_NOT_CONNECTED", message: "YouTube account disconnected." });
                }

                let token = await youtubeAdapter.ensureValidAccessToken(account);
                let step;
                try {
                    step = await youtubeAdapter.uploadResumableChunk({
                        sessionUri: session.providerSessionUri,
                        chunk,
                        start,
                        end,
                        totalBytes: total,
                        contentType: session.mimeType || "video/mp4",
                        accessToken: token,
                    });
                } catch (chunkErr) {
                    if (chunkErr?.response?.status === 401) {
                        const refreshed = await youtubeAdapter.refreshAccessToken(account);
                        token = refreshed.accessToken;
                        step = await youtubeAdapter.uploadResumableChunk({
                            sessionUri: session.providerSessionUri,
                            chunk,
                            start,
                            end,
                            totalBytes: total,
                            contentType: session.mimeType || "video/mp4",
                            accessToken: token,
                        });
                    } else {
                        throw chunkErr;
                    }
                }

                session.uploadedBytes = step.uploadedBytes;
                session.lastError = null;
                if (step.completed) {
                    const videoId = step.data?.id || null;
                    session.status = "completed";
                    session.externalId = videoId;

                    let thumbnailResult = {};
                    if (videoId && session.metadata?.thumbnailUrl) {
                        try {
                            thumbnailResult = await youtubeAdapter.setThumbnail({
                                accessToken: token,
                                videoId,
                                thumbnailUrl: session.metadata.thumbnailUrl,
                            });
                        } catch (tErr) {
                            thumbnailResult = { thumbnailSet: false, thumbnailError: tErr.message };
                        }
                    }

                    let playlistResult = {};
                    if (videoId && session.metadata?.playlistId) {
                        try {
                            playlistResult = await youtubeAdapter.addToPlaylist({
                                accessToken: token,
                                videoId,
                                playlistId: session.metadata.playlistId,
                            });
                        } catch (pErr) {
                            playlistResult = { playlistAdded: false, playlistError: pErr.message };
                        }
                    }

                    session.assetUrl = buildPlatformPostUrl("youtube", videoId, {
                        isShort: Boolean(session.metadata?.isShort),
                    });
                    await session.save();

                    if (videoId && session.metadata?.recordPost !== false) {
                        await consumeQuota(ownerId, "posts_published", 1, {
                            userId: req.userId,
                            jobId: `ytchunk:${session._id}`,
                            destinationCount: 1,
                            source: "composer",
                        }).catch(() => {});
                        await Post.create({
                            userId: req.userId,
                            socialAccountId: account._id,
                            platform: "youtube",
                            platforms: ["youtube"],
                            postType: session.metadata?.isShort ? "SHORT" : "VIDEO",
                            isShort: Boolean(session.metadata?.isShort),
                            title: session.metadata?.title || session.fileName,
                            description: session.metadata?.description || "",
                            contentText: session.metadata?.description || session.metadata?.title || session.fileName,
                            tags: Array.isArray(session.metadata?.tags) ? session.metadata.tags : [],
                            linkUrl: session.assetUrl,
                            resultUrl: session.assetUrl,
                            status: "published",
                            platformPostId: videoId,
                            publishedAt: new Date(),
                            timezone: session.metadata?.timezone || "UTC",
                            channelSettings: { uploadSessionId: String(session._id) },
                        }).catch(() => {});
                    }

                    return res.json({
                        success: true,
                        completed: true,
                        uploadedBytes: total,
                        totalBytes: total,
                        externalId: videoId,
                        url: session.assetUrl,
                        ...thumbnailResult,
                        ...playlistResult,
                    });
                }

                await session.save();
                return res.json({
                    success: true,
                    completed: false,
                    uploadedBytes: step.uploadedBytes,
                    totalBytes: total,
                });
            }

            if (session.provider === "tiktok") {
                const account = await SocialAccount.findOne({
                    userId: { $in: [String(req.userId), req.userId] },
                    platform: "tiktok",
                    isConnected: true,
                }).sort({ updatedAt: -1 });
                const token = account ? await tiktokAdapter.ensureValidAccessToken(account) : resolveAccountAccessToken(account);
                const ttRes = await fetch(session.providerSessionUri, {
                    method: "PUT",
                    headers: {
                        "Content-Type": session.mimeType || "video/mp4",
                        "Content-Length": String(chunk.length),
                        "Content-Range": `bytes ${start}-${end}/${total}`,
                        ...(token ? { Authorization: `Bearer ${token}` } : {}),
                    },
                    body: chunk,
                });
                if (!ttRes.ok && ttRes.status !== 206) {
                    const txt = await ttRes.text().catch(() => "");
                    throw new Error(`TikTok chunk upload failed (${ttRes.status}): ${txt.slice(0, 200)}`);
                }
                session.uploadedBytes = end + 1;
                const done = end + 1 >= total;
                if (done) session.status = "completed";
                await session.save();
                return res.json({
                    success: true,
                    completed: done,
                    uploadedBytes: session.uploadedBytes,
                    totalBytes: total,
                    externalId: session.externalId,
                });
            }

            return res.status(400).json({ success: false, message: `Unsupported chunked provider: ${session.provider}` });
        } catch (err) {
            return res.status(err?.response?.status || err.status || 502).json({
                success: false,
                code: err.code || "CHUNK_UPLOAD_FAILED",
                message: err?.response?.data?.error?.message || err.message,
            });
        }
    }
);

// POST /api/uploads/sessions/:id/complete — Record finished direct-to-Cloudinary upload
router.post("/sessions/:id/complete", authMiddleware, authorizePermissions(PERMISSIONS.content.create), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const session = await UploadSession.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!session) return res.status(404).json({ success: false, message: "Upload session not found." });

        session.status = "completed";
        session.uploadedBytes = session.totalBytes;
        if (req.body?.assetUrl) session.assetUrl = String(req.body.assetUrl);
        if (req.body?.publicId) session.tempAssetPublicId = String(req.body.publicId);
        if (req.body?.resourceType) session.tempAssetResourceType = String(req.body.resourceType);
        await session.save();

        return res.json({ success: true, session });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// DELETE /api/uploads/sessions/:id — Abort session & clean up temporary asset
router.delete("/sessions/:id", authMiddleware, authorizePermissions(PERMISSIONS.content.delete), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const session = await UploadSession.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!session) return res.status(404).json({ success: false, message: "Upload session not found." });

        if (session.tempAssetPublicId && session.tempAssetPublicId.startsWith("socialsync_temp/")) {
            await deleteTemporaryMedia(session.tempAssetPublicId, session.tempAssetResourceType || "video").catch(() => {});
        }
        session.status = "aborted";
        session.providerSessionUri = null;
        await session.save();
        return res.json({ success: true, message: "Upload session aborted and temporary asset cleaned up." });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
