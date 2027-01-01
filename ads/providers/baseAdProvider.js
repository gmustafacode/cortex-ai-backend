import { decrypt, isEncrypted } from "../../utils/encryption.js";
import { envConfig } from "../../config/env.js";

const dynamicAdProviderCreds = new Map();

export function setDynamicAdProviderCredentials(providerKey, creds = {}) {
    const key = String(providerKey || "").toLowerCase().trim();
    if (!key) return;
    dynamicAdProviderCreds.set(key, { ...creds });
}

export function resolveAdProviderCredential(providerKey, envName) {
    const fromEnv = (process.env[envName] || "").trim();
    if (fromEnv) return fromEnv;
    const bag = dynamicAdProviderCreds.get(String(providerKey || "").toLowerCase().trim());
    return bag && typeof bag[envName] === "string" ? bag[envName].trim() : "";
}

export class AdProviderError extends Error {
    constructor(message, { code = "AD_PROVIDER_ERROR", status = 500, retryable = false, needsReauth = false, details = null } = {}) {
        super(message);
        this.name = "AdProviderError";
        this.code = code;
        this.status = status;
        this.retryable = retryable;
        this.needsReauth = needsReauth;
        this.details = details;
    }
}

export function resolveEncryptedSecret(value) {
    if (!value) return null;
    if (isEncrypted(value)) return decrypt(value);
    return value;
}

export function getDefaultAdCallbackUrl(providerKey) {
    return `${envConfig.backendUrl}/api/ads/oauth/${providerKey}/callback`;
}

export function classifyAdHttpError(providerLabel, err, fallbackMessage = "Provider request failed") {
    const status = err?.response?.status || err?.status || 500;
    const providerPayload = err?.response?.data;
    const msg =
        providerPayload?.error_description ||
        providerPayload?.error?.message ||
        providerPayload?.message ||
        err?.message ||
        fallbackMessage;

    if (status === 401 || status === 403) {
        return new AdProviderError(`${providerLabel} authorization error: ${msg}`, {
            code: status === 401 ? "AUTH_EXPIRED" : "INSUFFICIENT_SCOPE",
            status,
            needsReauth: status === 401,
            retryable: false,
            details: providerPayload || null,
        });
    }
    if (status === 429) {
        return new AdProviderError(`${providerLabel} API rate limit exceeded: ${msg}`, {
            code: "RATE_LIMITED",
            status: 429,
            retryable: true,
            details: providerPayload || null,
        });
    }
    return new AdProviderError(`${providerLabel} API error: ${msg}`, {
        code: "PROVIDER_API_ERROR",
        status,
        retryable: status >= 500,
        details: providerPayload || null,
    });
}
