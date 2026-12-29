import User from "../models/user.model.js";

const MAX_FAILED_ATTEMPTS = 5;
const LOCK_DURATION_MS = 15 * 60 * 1000;

/**
 * Protects credential login endpoints against brute-force attacks and disabled/suspended accounts
 * without altering the underlying controller token contract.
 */
export const loginBruteForceGuard = async (req, res, next) => {
    try {
        const email = String(req.body?.email || "").trim().toLowerCase();
        if (!email) return next();

        const user = await User.findOne({ email }).select(
            "_id email status isActive isBlocked lockUntil failedLoginAttempts"
        );
        if (!user) return next();

        if (user.isActive === false || user.status === "suspended" || user.status === "blocked" || user.isBlocked) {
            return res.status(403).json({
                success: false,
                code: "ACCOUNT_INACTIVE",
                message: "This account is inactive, suspended, or blocked. Contact administrator.",
            });
        }

        if (user.lockUntil && user.lockUntil > new Date()) {
            const retryAfterSeconds = Math.max(1, Math.ceil((user.lockUntil.getTime() - Date.now()) / 1000));
            return res.status(429).json({
                success: false,
                code: "ACCOUNT_LOCKED",
                retryAfterSeconds,
                message: `Too many failed login attempts. Try again in ${Math.ceil(retryAfterSeconds / 60)} minute(s).`,
            });
        }

        const originalJson = res.json.bind(res);
        res.json = (body) => {
            if (res.statusCode === 401) {
                const nextAttempts = (user.failedLoginAttempts || 0) + 1;
                const update = { failedLoginAttempts: nextAttempts };
                if (nextAttempts >= MAX_FAILED_ATTEMPTS) {
                    update.lockUntil = new Date(Date.now() + LOCK_DURATION_MS);
                }
                User.updateOne({ _id: user._id }, { $set: update }).catch(() => {});
            } else if (res.statusCode >= 200 && res.statusCode < 300 && body?.token) {
                User.updateOne(
                    { _id: user._id },
                    { $set: { failedLoginAttempts: 0, lockUntil: null, lastLoginAt: new Date() } }
                ).catch(() => {});
            }
            return originalJson(body);
        };

        return next();
    } catch {
        return next();
    }
};
