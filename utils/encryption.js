import crypto from "crypto";

const IV_LENGTH = 12; // GCM recommended IV length

const getEncryptionKey = () => {
    const key = process.env.ENCRYPTION_KEY;
    if (!key || key.length < 32) {
        throw new Error("ENCRYPTION_KEY environment variable must be configured with at least 32 characters.");
    }
    return Buffer.from(key.slice(0, 32), "utf8");
};

/**
 * Encrypts text using AES-256-GCM.
 * Format: iv (hex):authTag (hex):encryptedText (hex)
 */
export function encrypt(text) {
    if (!text) return "";
    const key = getEncryptionKey();
    const iv = crypto.randomBytes(IV_LENGTH);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);

    let encrypted = cipher.update(String(text), "utf8", "hex");
    encrypted += cipher.final("hex");
    const authTag = cipher.getAuthTag().toString("hex");

    return `${iv.toString("hex")}:${authTag}:${encrypted}`;
}

/**
 * Decrypts text encrypted with AES-256-GCM (or legacy AES-256-CBC).
 */
export function decrypt(text) {
    if (!text) return "";
    const textParts = String(text).split(":");
    const key = getEncryptionKey();

    // Legacy AES-256-CBC fallback (iv:ciphertext)
    if (textParts.length === 2) {
        const iv = Buffer.from(textParts[0], "hex");
        const encryptedText = Buffer.from(textParts[1], "hex");
        const decipher = crypto.createDecipheriv("aes-256-cbc", key, iv);
        const decrypted = Buffer.concat([decipher.update(encryptedText), decipher.final()]);
        return decrypted.toString("utf8");
    }

    if (textParts.length !== 3) {
        throw new Error("Invalid encrypted text format");
    }

    const iv = Buffer.from(textParts[0], "hex");
    const authTag = Buffer.from(textParts[1], "hex");
    const encryptedText = textParts[2];

    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(encryptedText, "hex", "utf8");
    decrypted += decipher.final("utf8");
    return decrypted;
}

/**
 * Returns true if value looks like an encrypted iv:tag:data or legacy iv:data string.
 */
export function isEncrypted(value) {
    if (typeof value !== "string") return false;
    const parts = value.split(":");
    return (parts.length === 3 || parts.length === 2) && parts.every((p) => /^[0-9a-f]+$/i.test(p));
}

/**
 * Hashes sensitive one-time tokens (reset/verify/session) with SHA-256.
 */
export function hashToken(token) {
    return crypto.createHash("sha256").update(String(token)).digest("hex");
}

/**
 * Constant-time string comparison for webhook signatures and secrets.
 */
export function safeEqual(a, b) {
    if (typeof a !== "string" || typeof b !== "string") return false;
    const bufA = Buffer.from(a);
    const bufB = Buffer.from(b);
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}
