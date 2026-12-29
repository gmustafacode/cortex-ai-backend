import crypto from "crypto";

// Standard HTTP security headers (Helmet-equivalent without extra dependency)
export const securityHeaders = (req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("X-XSS-Protection", "0");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (process.env.NODE_ENV === "production") {
        res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    res.setHeader("X-Request-Id", req.headers["x-request-id"] || crypto.randomUUID());
    next();
};

// Recursively strip MongoDB operator keys ($..., prototype pollution keys)
function sanitizeObject(obj) {
    if (!obj || typeof obj !== "object") return obj;
    if (Array.isArray(obj)) {
        for (const item of obj) sanitizeObject(item);
        return obj;
    }
    for (const key of Object.keys(obj)) {
        if (key.startsWith("$") || key === "__proto__" || key === "constructor" || key === "prototype") {
            delete obj[key];
            continue;
        }
        sanitizeObject(obj[key]);
    }
    return obj;
}

export const mongoSanitize = (req, _res, next) => {
    if (req.body) sanitizeObject(req.body);
    if (req.query) sanitizeObject(req.query);
    if (req.params) sanitizeObject(req.params);
    next();
};

// In-memory sliding-window rate limiter (use Redis-backed limiter when REDIS_URL is configured at scale)
export const createRateLimiter = ({ windowMs = 60_000, max = 120, keyPrefix = "global" } = {}) => {
    const buckets = new Map();

    // Periodic cleanup every 5 minutes
    const cleanup = setInterval(() => {
        const now = Date.now();
        for (const [k, entry] of buckets.entries()) {
            if (now - entry.windowStart >= windowMs) buckets.delete(k);
        }
    }, Math.max(windowMs, 5 * 60_000));
    if (typeof cleanup.unref === "function") cleanup.unref();

    return (req, res, next) => {
        const ip = req.ip || req.socket?.remoteAddress || "unknown";
        const id = req.userId || ip;
        const key = `${keyPrefix}:${id}`;
        const now = Date.now();

        let entry = buckets.get(key);
        if (!entry || now - entry.windowStart >= windowMs) {
            entry = { count: 0, windowStart: now };
            buckets.set(key, entry);
        }
        entry.count += 1;

        const remaining = Math.max(0, max - entry.count);
        res.setHeader("X-RateLimit-Limit", String(max));
        res.setHeader("X-RateLimit-Remaining", String(remaining));

        if (entry.count > max) {
            const retryAfter = Math.ceil((entry.windowStart + windowMs - now) / 1000);
            res.setHeader("Retry-After", String(Math.max(1, retryAfter)));
            return res.status(429).json({
                success: false,
                code: "RATE_LIMIT_EXCEEDED",
                message: "Too many requests. Please try again later.",
            });
        }
        next();
    };
};

// Typed application error helper
export class ApiError extends Error {
    constructor(status, message, code = "API_ERROR", details = null) {
        super(message);
        this.status = status;
        this.code = code;
        this.details = details;
    }
}

export const asyncHandler = (fn) => (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
};

// Standardized success / error response helpers
export const sendSuccess = (res, data = {}, status = 200, meta = undefined) => {
    const payload = { success: true, ...data };
    if (meta) payload.meta = meta;
    return res.status(status).json(payload);
};
