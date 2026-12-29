import express from "express";
import crypto from "crypto";
import axios from "axios";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import Subscription from "../models/subscription.model.js";
import Payment from "../models/payment.model.js";
import Coupon from "../models/coupon.model.js";
import {
    PLAN_CATALOG,
    getAllPlans,
    getPlanDefinition,
    getOrCreateSubscription,
    getUsageSummary,
} from "../services/quota.service.js";
import { safeEqual } from "../utils/encryption.js";
import { logAudit } from "../services/audit.service.js";

const router = express.Router();

function getProviderReadiness() {
    return {
        paddle: Boolean(process.env.PADDLE_API_KEY && process.env.PADDLE_WEBHOOK_SECRET),
        safepay: Boolean(process.env.SAFEPAY_API_KEY && process.env.SAFEPAY_WEBHOOK_SECRET),
        stripe: Boolean(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_WEBHOOK_SECRET),
    };
}

// ─── Verified Stripe Webhook (HMAC SHA-256) ───────────────────────────────────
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
    const expected = crypto.createHmac("sha256", webhookSecret).update(`${parts.t}.${payload}`).digest("hex");
    if (!safeEqual(expected, parts.v1)) {
        return res.status(401).json({ success: false, message: "Invalid webhook signature." });
    }

    try {
        const event = JSON.parse(payload);
        if (event.id) {
            const exists = await Payment.findOne({ provider: "stripe", externalEventId: event.id }).lean();
            if (exists) return res.json({ received: true, deduplicated: true });
        }

        if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
            const subObj = event.data?.object || {};
            const planId = event.type === "customer.subscription.deleted" ? "free" : (subObj.metadata?.plan || "pro");
            const planDef = await getPlanDefinition(planId);
            await Subscription.findOneAndUpdate(
                { stripeSubscriptionId: subObj.id },
                {
                    $set: {
                        plan: planDef.id,
                        status: subObj.status || "active",
                        limits: planDef.limits,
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

// ─── Verified Paddle Webhook (Merchant of Record, HMAC SHA-256) ─────────────
router.post("/webhook/paddle", express.raw({ type: "application/json" }), async (req, res) => {
    const webhookSecret = process.env.PADDLE_WEBHOOK_SECRET;
    if (!webhookSecret) {
        return res.status(503).json({
            success: false,
            code: "PADDLE_NOT_CONFIGURED",
            message: "PADDLE_WEBHOOK_SECRET is not configured.",
        });
    }

    const sigHeader = String(req.headers["paddle-signature"] || "");
    const parts = Object.fromEntries(sigHeader.split(";").map((kv) => kv.trim().split("=")));
    if (!parts.ts || !parts.h1) {
        return res.status(400).json({ success: false, message: "Missing Paddle-Signature header." });
    }

    const payload = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : JSON.stringify(req.body);
    const expected = crypto.createHmac("sha256", webhookSecret).update(`${parts.ts}:${payload}`).digest("hex");
    if (!safeEqual(expected, parts.h1)) {
        return res.status(401).json({ success: false, message: "Invalid Paddle webhook signature." });
    }

    try {
        const event = JSON.parse(payload);
        const eventId = event.event_id || event.notification_id;
        if (eventId) {
            const exists = await Payment.findOne({ provider: "paddle", externalEventId: eventId }).lean();
            if (exists) return res.json({ received: true, deduplicated: true });
        }

        const data = event.data || {};
        const customData = data.custom_data || {};
        const workspaceOwnerId = customData.workspaceOwnerId;
        const planId = String(customData.planId || "pro").toLowerCase();
        const planDef = await getPlanDefinition(planId);

        if (workspaceOwnerId && ["subscription.activated", "subscription.updated", "transaction.completed"].includes(event.event_type)) {
            await Subscription.findOneAndUpdate(
                { workspaceOwnerId: String(workspaceOwnerId) },
                {
                    $set: {
                        plan: planDef.id,
                        status: data.status === "trialing" ? "trialing" : "active",
                        paymentProvider: "paddle",
                        paddleCustomerId: data.customer_id || null,
                        paddleSubscriptionId: data.subscription_id || data.id || null,
                        limits: planDef.limits,
                        lastSyncedAt: new Date(),
                    },
                },
                { upsert: true }
            );
            await Payment.create({
                workspaceOwnerId: String(workspaceOwnerId),
                provider: "paddle",
                externalEventId: eventId || undefined,
                externalTransactionId: data.id || null,
                planId: planDef.id,
                amountCents: Number(data.details?.totals?.total || planDef.priceMonthlyCents || 0),
                currency: String(data.currency_code || "usd").toLowerCase(),
                status: "paid",
                paidAt: new Date(),
            }).catch(() => {});
        } else if (workspaceOwnerId && event.event_type === "subscription.canceled") {
            const freeDef = await getPlanDefinition("free");
            await Subscription.findOneAndUpdate(
                { workspaceOwnerId: String(workspaceOwnerId) },
                { $set: { plan: "free", status: "canceled", limits: freeDef.limits, lastSyncedAt: new Date() } }
            );
        }

        return res.json({ received: true });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

// ─── Verified Safepay Webhook (HMAC SHA-256) ─────────────────────────────────
router.post("/webhook/safepay", express.raw({ type: "application/json" }), async (req, res) => {
    const webhookSecret = process.env.SAFEPAY_WEBHOOK_SECRET;
    if (!webhookSecret) {
        return res.status(503).json({
            success: false,
            code: "SAFEPAY_NOT_CONFIGURED",
            message: "SAFEPAY_WEBHOOK_SECRET is not configured.",
        });
    }

    const sig = String(req.headers["x-sfpy-signature"] || "");
    if (!sig) return res.status(400).json({ success: false, message: "Missing X-SFPY-SIGNATURE header." });

    const payload = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : JSON.stringify(req.body);
    const expected = crypto.createHmac("sha256", webhookSecret).update(payload).digest("hex");
    if (!safeEqual(expected, sig)) {
        return res.status(401).json({ success: false, message: "Invalid Safepay webhook signature." });
    }

    try {
        const event = JSON.parse(payload);
        const tracker = event.data?.tracker || event.tracker;
        const workspaceOwnerId = event.data?.metadata?.workspaceOwnerId;
        const planId = String(event.data?.metadata?.planId || "pro").toLowerCase();
        if (tracker) {
            const exists = await Payment.findOne({ provider: "safepay", externalEventId: tracker }).lean();
            if (exists) return res.json({ received: true, deduplicated: true });
        }

        if (workspaceOwnerId && event.type === "payment.succeeded") {
            const planDef = await getPlanDefinition(planId);
            await Subscription.findOneAndUpdate(
                { workspaceOwnerId: String(workspaceOwnerId) },
                {
                    $set: {
                        plan: planDef.id,
                        status: "active",
                        paymentProvider: "safepay",
                        safepayTrackerId: tracker || null,
                        limits: planDef.limits,
                        lastSyncedAt: new Date(),
                    },
                },
                { upsert: true }
            );
            await Payment.create({
                workspaceOwnerId: String(workspaceOwnerId),
                provider: "safepay",
                externalEventId: tracker || undefined,
                externalTransactionId: tracker || null,
                planId: planDef.id,
                amountCents: Number(event.data?.amount || planDef.priceMonthlyCents || 0),
                currency: String(event.data?.currency || "pkr").toLowerCase(),
                status: "paid",
                paidAt: new Date(),
            }).catch(() => {});
        }
        return res.json({ received: true });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

// Public plans listing (for Pricing page)
router.get("/plans", async (_req, res) => {
    const plans = await getAllPlans();
    const providers = getProviderReadiness();
    res.json({
        success: true,
        paymentGatewayConfigured: providers.paddle || providers.safepay || providers.stripe,
        providers,
        plans,
    });
});

router.use(authMiddleware);

router.get("/subscription", authorizePermissions(PERMISSIONS.billing.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const [subscription, usage, payments] = await Promise.all([
            getOrCreateSubscription(ownerId),
            getUsageSummary(ownerId),
            Payment.find({ workspaceOwnerId: ownerId }).sort({ createdAt: -1 }).limit(20).lean(),
        ]);
        const providers = getProviderReadiness();
        res.json({
            success: true,
            paymentGatewayConfigured: providers.paddle || providers.safepay || providers.stripe,
            providers,
            subscription,
            usage,
            payments,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/validate-coupon", authorizePermissions(PERMISSIONS.billing.read), async (req, res) => {
    try {
        const code = String(req.body.code || "").toUpperCase().trim();
        if (!code) return res.status(400).json({ success: false, message: "Coupon code is required." });
        const coupon = await Coupon.findOne({ code, isActive: true }).lean();
        if (!coupon) return res.status(404).json({ success: false, message: "Coupon not found or inactive." });
        if (coupon.expiresAt && new Date(coupon.expiresAt) < new Date()) {
            return res.status(400).json({ success: false, message: "Coupon has expired." });
        }
        if (coupon.maxRedemptions && coupon.redeemedCount >= coupon.maxRedemptions) {
            return res.status(400).json({ success: false, message: "Coupon redemption limit reached." });
        }
        res.json({ success: true, coupon });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/checkout", authorizePermissions(PERMISSIONS.billing.manage), async (req, res) => {
    try {
        const planId = String(req.body.plan || "").toLowerCase();
        const billingCycle = req.body.billingCycle === "yearly" ? "yearly" : "monthly";
        const provider = String(req.body.provider || "paddle").toLowerCase();
        const plan = await getPlanDefinition(planId);
        if (!plan) return res.status(400).json({ success: false, message: "Invalid plan selected." });

        const ownerId = resolveWorkspaceOwnerId(req.user);
        const providers = getProviderReadiness();

        if (provider === "paddle") {
            if (!providers.paddle) {
                return res.status(503).json({
                    success: false,
                    code: "PADDLE_NOT_CONFIGURED",
                    message: "Paddle Merchant of Record is not configured. Set PADDLE_API_KEY and PADDLE_WEBHOOK_SECRET to enable live checkout.",
                });
            }
            const priceId = billingCycle === "yearly"
                ? (plan.providerIds?.paddleYearlyPriceId || process.env[`PADDLE_PRICE_${planId.toUpperCase()}_YEARLY`])
                : (plan.providerIds?.paddleMonthlyPriceId || process.env[`PADDLE_PRICE_${planId.toUpperCase()}_MONTHLY`]);
            if (!priceId) {
                return res.status(501).json({
                    success: false,
                    code: "PADDLE_PRICE_ID_REQUIRED",
                    message: `Configure Paddle Price ID for ${planId} (${billingCycle}).`,
                });
            }
            const paddleApiBase = process.env.PADDLE_SANDBOX === "true"
                ? "https://sandbox-api.paddle.com"
                : "https://api.paddle.com";
            const txRes = await axios.post(
                `${paddleApiBase}/transactions`,
                {
                    items: [{ price_id: priceId, quantity: 1 }],
                    custom_data: { workspaceOwnerId: ownerId, planId, billingCycle },
                },
                { headers: { Authorization: `Bearer ${process.env.PADDLE_API_KEY}`, "Content-Type": "application/json" } }
            );
            await logAudit({ req, action: "billing.paddle_checkout", resourceType: "subscription", workspaceOwnerId: ownerId, metadata: { planId, billingCycle } });
            return res.json({
                success: true,
                provider: "paddle",
                transactionId: txRes.data?.data?.id,
                checkoutUrl: txRes.data?.data?.checkout?.url || null,
            });
        }

        if (provider === "safepay") {
            if (!providers.safepay) {
                return res.status(503).json({
                    success: false,
                    code: "SAFEPAY_NOT_CONFIGURED",
                    message: "Safepay is not configured. Set SAFEPAY_API_KEY and SAFEPAY_WEBHOOK_SECRET to enable live checkout.",
                });
            }
            return res.status(501).json({
                success: false,
                code: "SAFEPAY_CHECKOUT_READY",
                message: "Safepay credentials detected. Supply SAFEPAY_MERCHANT_URL / checkout redirect configuration.",
            });
        }

        if (!providers.stripe) {
            return res.status(503).json({
                success: false,
                code: "BILLING_NOT_CONFIGURED",
                message: "Payment gateway is not configured on this server. Set Paddle, Safepay, or Stripe credentials.",
            });
        }

        await logAudit({ req, action: "billing.checkout_init", resourceType: "subscription", workspaceOwnerId: ownerId, metadata: { planId, provider } });
        res.status(501).json({
            success: false,
            code: "STRIPE_PRICE_ID_REQUIRED",
            message: `Stripe secret key detected. Complete checkout session wiring with STRIPE_PRICE_${planId.toUpperCase()}.`,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/cancel", authorizePermissions(PERMISSIONS.billing.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const sub = await Subscription.findOneAndUpdate(
            { workspaceOwnerId: ownerId },
            { $set: { cancelAtPeriodEnd: true, lastSyncedAt: new Date() } },
            { new: true }
        );
        await logAudit({ req, action: "billing.cancel_requested", resourceType: "subscription", workspaceOwnerId: ownerId });
        res.json({ success: true, subscription: sub });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/invoices", authorizePermissions(PERMISSIONS.billing.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const [sub, payments] = await Promise.all([
            getOrCreateSubscription(ownerId),
            Payment.find({ workspaceOwnerId: ownerId }).sort({ createdAt: -1 }).lean(),
        ]);
        res.json({ success: true, invoices: sub.invoices || [], payments });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
