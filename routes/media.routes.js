import express from "express";
import multer from "multer";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS } from "../lib/rbac.js";
import {
    searchUnsplash,
    searchPexels,
    uploadMedia,
    cleanupTemporaryMedia
} from "../controllers/media.controller.js";

const router = express.Router();

const ALLOWED_MEDIA_MIMES = new Set([
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/gif",
    "video/mp4",
    "video/quicktime",
    "video/webm",
    "video/x-msvideo",
    "video/x-matroska",
    "application/pdf",
]);

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 1024 * 1024 * 100 // 100MB limit for legacy multipart upload; larger videos use direct/chunked /api/uploads
    },
    fileFilter: (_req, file, cb) => {
        if (!file.mimetype || ALLOWED_MEDIA_MIMES.has(file.mimetype)) return cb(null, true);
        return cb(new Error(`Unsupported media MIME type: ${file.mimetype}`));
    },
});

// Media search endpoints
router.get("/unsplash", authMiddleware, authorizePermissions(PERMISSIONS.content.read), searchUnsplash);
router.get("/pexels", authMiddleware, authorizePermissions(PERMISSIONS.content.read), searchPexels);

// Temporary media upload endpoint
router.post(
    "/upload",
    authMiddleware,
    authorizePermissions(PERMISSIONS.content.create),
    (req, res, next) => {
        upload.any()(req, res, (err) => {
            if (err) return next(err);
            if (!req.file && req.files && req.files.length > 0) {
                req.file = req.files.find((f) => f.fieldname === "file" || f.fieldname === "video" || f.fieldname === "image") || req.files[0];
            }
            next();
        });
    },
    uploadMedia
);

// Manual cleanup endpoint
router.delete("/temporary/:publicId", authMiddleware, authorizePermissions(PERMISSIONS.content.delete), cleanupTemporaryMedia);

export default router;
