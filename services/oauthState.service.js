import crypto from "crypto";
import OAuthState from "../models/oauthState.model.js";

const DEFAULT_TTL_MS = 10 * 60 * 1000; // 10 minutes

export function generatePKCE() {
    const codeVerifier = crypto.randomBytes(32).toString("base64url");
    const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
    return { codeVerifier, codeChallenge };
}

/**
 * Stores an opaque, single-use CSRF state nonce (plus optional PKCE verifier)
 * in MongoDB with TTL expiry — never leaks JWTs in URLs or shares state in req.app.locals.
 */
export async function createOAuthState({ provider, userId, codeVerifier = null, redirectUri = null, isMobileFlow = false, metadata = {} }) {
    const state = crypto.randomBytes(32).toString("hex");
    await OAuthState.create({
        state,
        provider: String(provider).toLowerCase(),
        userId: String(userId),
        codeVerifier,
        redirectUri,
        isMobileFlow: Boolean(isMobileFlow),
        metadata,
        expiresAt: new Date(Date.now() + DEFAULT_TTL_MS),
    });
    return state;
}

/**
 * Atomically retrieves and deletes a single-use OAuth state record.
 */
export async function consumeOAuthState(state, provider) {
    if (!state || typeof state !== "string") return null;
    const record = await OAuthState.findOneAndDelete({
        state,
        provider: String(provider).toLowerCase(),
        expiresAt: { $gt: new Date() },
    }).lean();
    return record || null;
}
