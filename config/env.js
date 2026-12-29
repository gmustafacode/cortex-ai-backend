import "dotenv/config";

const isProd = process.env.NODE_ENV === "production";

export const parseAllowedOrigins = () => {
    const raw = process.env.ALLOWED_ORIGINS || "";
    const fromList = raw.split(",").map((s) => s.trim()).filter(Boolean);
    const defaults = isProd
        ? []
        : ["http://localhost:5173", "http://localhost:3000", "http://127.0.0.1:5173"];
    if (process.env.FRONTEND_URL) fromList.push(process.env.FRONTEND_URL.trim());
    return [...new Set([...fromList, ...defaults])];
};

export const validateStartupEnv = ({ strict = isProd } = {}) => {
    const errors = [];
    const warnings = [];

    if (!process.env.MONGO_URI) {
        errors.push("MONGO_URI is required");
    }
    if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
        const msg = "JWT_SECRET must be set and at least 32 characters long";
        if (strict) errors.push(msg);
        else warnings.push(msg);
    }
    if (!process.env.ENCRYPTION_KEY || process.env.ENCRYPTION_KEY.length < 32) {
        const msg = "ENCRYPTION_KEY must be set and at least 32 characters long";
        if (strict) errors.push(msg);
        else warnings.push(msg);
    }
    if (strict && parseAllowedOrigins().length === 0) {
        warnings.push("ALLOWED_ORIGINS / FRONTEND_URL not set; cross-origin browser requests will be denied");
    }

    return { ok: errors.length === 0, errors, warnings };
};

export const envConfig = {
    get isProd() { return process.env.NODE_ENV === "production"; },
    get port() { return Number(process.env.PORT) || 8000; },
    get frontendUrl() { return (process.env.FRONTEND_URL || "http://localhost:5173").replace(/\/+$/, ""); },
    get backendUrl() { return (process.env.BACKEND_URL || `http://localhost:${Number(process.env.PORT) || 8000}`).replace(/\/+$/, ""); },
    get allowedOrigins() { return parseAllowedOrigins(); },
    get jwtExpiresIn() { return process.env.JWT_EXPIRES_IN || "7d"; },
};
