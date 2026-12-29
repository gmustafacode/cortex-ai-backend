import { decrypt, isEncrypted } from "../utils/encryption.js";

export class AdapterError extends Error {
    constructor(message, { code = "PROVIDER_ERROR", status = 502, retryable = false, needsAction = false, details = null } = {}) {
        super(message);
        this.name = "AdapterError";
        this.code = code;
        this.status = status;
        this.retryable = retryable;
        this.needsAction = needsAction;
        this.details = details;
    }
}

export function resolveAccountAccessToken(account) {
    if (account?.encryptedAccessToken) {
        return decrypt(account.encryptedAccessToken);
    }
    if (account?.accessToken) {
        return isEncrypted(account.accessToken) ? decrypt(account.accessToken) : account.accessToken;
    }
    return null;
}

export function resolveAccountRefreshToken(account) {
    if (account?.encryptedRefreshToken) {
        return decrypt(account.encryptedRefreshToken);
    }
    if (account?.refreshToken) {
        return isEncrypted(account.refreshToken) ? decrypt(account.refreshToken) : account.refreshToken;
    }
    return null;
}

/**
 * Normalizes provider HTTP errors into typed AdapterError so the publishing worker
 * knows whether to retry with backoff or move the job to needs_action.
 */
export function classifyProviderError(platform, err) {
    if (err instanceof AdapterError) return err;
    const status = err?.response?.status || err?.status || 0;
    const providerMsg =
        err?.response?.data?.error?.message ||
        err?.response?.data?.error_description ||
        err?.response?.data?.detail ||
        err?.response?.data?.message ||
        err?.message ||
        "Unknown provider error";

    if (status === 401) {
        return new AdapterError(`${platform}: authentication expired or revoked — ${providerMsg}`, {
            code: "AUTH_EXPIRED",
            status: 401,
            retryable: false,
            needsAction: true,
        });
    }
    if (status === 403) {
        return new AdapterError(`${platform}: permission denied or API tier restricted — ${providerMsg}`, {
            code: "PERMISSION_DENIED",
            status: 403,
            retryable: false,
            needsAction: true,
        });
    }
    if (status === 429) {
        return new AdapterError(`${platform}: rate limit reached — ${providerMsg}`, {
            code: "RATE_LIMITED",
            status: 429,
            retryable: true,
            needsAction: false,
        });
    }
    if (status >= 500 || status === 0) {
        return new AdapterError(`${platform}: temporary provider error — ${providerMsg}`, {
            code: "PROVIDER_UNAVAILABLE",
            status: status || 503,
            retryable: true,
            needsAction: false,
        });
    }
    return new AdapterError(`${platform}: ${providerMsg}`, {
        code: "PROVIDER_ERROR",
        status: status || 400,
        retryable: false,
        needsAction: true,
    });
}
