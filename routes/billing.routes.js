import express from "express";
import crypto from "crypto";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import Subscription from "../models/subscription.model.js";
import { PLAN_CATALOG, getOrCreateSubscription, getUsageSummary } from "../services/quota.service.js";
import { safeEqual } from "../utils/encryption.js";
import { logAudit } from "../services/audit.service.js";

const router = express.Router();

// Verified Stripe webhook endpoint (HMAC SHA-256 signature verification)
router.post("/webhook", express.raw({ type: "application/json" }), async (req, res) => {
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!webhookSecret) {
        return res.status(503).json({
            success: false,
            code: "BILLING_NOT_CONFIGURED",
            message: "STRIPE_WEBHOOK_SECRET is not configured.",
        });
    }

    const sigHeader = String(req.headers["stripe-signature"] || "");
    const parts = Object.fromEntries(sigHeader.split(",").map((kv) => kv.split("=")));
    if (!parts.t || !parts.v1) {
        return res.status(400).json({ success: false, message: "Missing Stripe signature header." });
    }

    const payload = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : JSON.stringify(req.body);
    const expected = crypto
        .createHmac("sha256", webhookSecret)
        .update(`${parts.t}.${payload}`)
        .digest("hex");

    if (!safeEqual(expected, parts.v1)) {
        return res.status(401).json({ success: false, message: "Invalid webhook signature." });
    }

    try {
        const event = JSON.parse(payload);
        if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
            const subObj = event.data?.object || {};
            const plan = event.type === "customer.subscription.deleted" ? "free" : (subObj.metadata?.plan || "pro");
            await Subscription.findOneAndUpdate(
                { stripeSubscriptionId: subObj.id },
                {
                    $set: {
                        plan: PLAN_CATALOG[plan] ? plan : "free",
                        status: subObj.status || "active",
                        limits: (PLAN_CATALOG[plan] || PLAN_CATALOG.free).limits,
                        lastSyncedAt: new Date(),
                    },
                }
            );
        }
        return res.json({ received: true });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

router.use(authMiddleware);

router.get("/plans", (_req, res) => {
    res.json({
        success: true,
        paymentGatewayConfigured: Boolean(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_WEBHOOK_SECRET),
        plans: Object.values(PLAN_CATALOG),
    });
});

router.get("/subscription", authorizePermissions(PERMISSIONS.billing.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const [subscription, usage] = await Promise.all([
            getOrCreateSubscription(ownerId),
            getUsageSummary(ownerId),
        ]);
        res.json({
            success: true,
            paymentGatewayConfigured: Boolean(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_WEBHOOK_SECRET),
            subscription,
            usage,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/checkout", authorizePermissions(PERMISSIONS.billing.manage), async (req, res) => {
    try {
        const planId = String(req.body.plan || "").toLowerCase();
        const plan = PLAN_CATALOG[planId];
        if (!plan) return res.status(400).json({ success: false, message: "Invalid plan selected." });

        // Never fake live payment processing when Stripe is not configured.
        if (!process.env.STRIPE_SECRET_KEY) {
            return res.status(503).json({
                success: false,
                code: "BILLING_NOT_CONFIGURED",
                message: "Payment gateway (Stripe) is not configured on this server. Set STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET to enable live checkout.",
            });
        }

        const ownerId = resolveWorkspaceOwnerId(req.user);
        await logAudit({ req, action: "billing.checkout_init", resourceType: "subscription", workspaceOwnerId: ownerId, metadata: { planId } });

        res.status(501).json({
            success: false,
            code: "STRIPE_PRICE_ID_REQUIRED",
            message: `Stripe secret key detected. Complete checkout session wiring with STRIPE_PRICE_${planId.toUpperCase()}.`,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/invoices", authorizePermissions(PERMISSIONS.billing.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const sub = await getOrCreateSubscription(ownerId);
        res.json({ success: true, invoices: sub.invoices || [] });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
