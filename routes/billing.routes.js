import express from "express";
import crypto from "crypto";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import Subscription from "../models/subscription.model.js";
import Payment from "../models/payment.model.js";
import Invoice from "../models/invoice.model.js";
import Coupon from "../models/coupon.model.js";
import {
    PLAN_CATALOG,
    BILLING_DURATIONS,
    AI_CREDIT_COSTS,
    PRICING_CURRENCY,
    getCorePlatformRegistry,
} from "../config/pricing.config.js";
import {
    getAllPlans,
    getPlanDefinition,
    getOrCreateSubscription,
    getUsageSummary,
    seedDefaultPlans,
} from "../services/quota.service.js";
import {
    getPaymentProviderReadiness,
    getSimpleProviderFlags,
    calculateQuote,
    initiateCheckout,
    recordVerifiedPaymentAndActivate,
    recordFailedPayment,
    verifyHmacSignature,
} from "../services/payment.service.js";
import { safeEqual } from "../utils/encryption.js";
import { envConfig } from "../config/env.js";
import { logAudit } from "../services/audit.service.js";

const router = express.Router();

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
        const obj = event.data?.object || {};
        const meta = obj.metadata || {};
        if (event.type === "checkout.session.completed" && meta.workspaceOwnerId) {
            const result = await recordVerifiedPaymentAndActivate({
                provider: "stripe",
                externalEventId: event.id,
                externalTransactionId: obj.payment_intent || obj.id,
                workspaceOwnerId: meta.workspaceOwnerId,
                planId: meta.planId || "pro",
                billingCycle: meta.billingCycle || "monthly",
                amountPkr: Math.round(Number(obj.amount_total || 0) / 100),
                currency: PRICING_CURRENCY,
                invoiceNumber: meta.invoiceNumber,
                paymentId: meta.paymentId,
            });
            return res.json({ received: true, deduplicated: result.deduplicated });
        }
        if (event.type === "invoice.payment_failed") {
            await recordFailedPayment({
                provider: "stripe",
                externalEventId: event.id,
                externalTransactionId: obj.id,
                workspaceOwnerId: meta.workspaceOwnerId,
                failureReason: obj.last_finalization_error?.message || "Stripe renewal failed",
            });
        } else if (event.type === "customer.subscription.deleted") {
            const freeDef = await getPlanDefinition("free");
            await Subscription.findOneAndUpdate(
                { stripeSubscriptionId: obj.id },
                { $set: { plan: "free", status: "cancelled", limits: freeDef.limits, features: freeDef.features, lastSyncedAt: new Date() } }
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
        const data = event.data || {};
        const customData = data.custom_data || {};
        const workspaceOwnerId = customData.workspaceOwnerId;

        if (workspaceOwnerId && ["subscription.activated", "subscription.updated", "transaction.completed"].includes(event.event_type)) {
            const result = await recordVerifiedPaymentAndActivate({
                provider: "paddle",
                externalEventId: eventId,
                externalTransactionId: data.id || null,
                workspaceOwnerId,
                planId: String(customData.planId || "pro").toLowerCase(),
                billingCycle: customData.billingCycle || "monthly",
                amountPkr: Number(customData.amountPkr || 0) || undefined,
                currency: PRICING_CURRENCY,
                invoiceNumber: customData.invoiceNumber,
                paymentId: customData.paymentId,
            });
            return res.json({ received: true, deduplicated: result.deduplicated });
        }
        if (workspaceOwnerId && ["transaction.payment_failed", "subscription.past_due"].includes(event.event_type)) {
            await recordFailedPayment({
                provider: "paddle",
                externalEventId: eventId,
                externalTransactionId: data.id,
                workspaceOwnerId,
                failureReason: "Paddle payment failed",
                paymentId: customData.paymentId,
            });
        } else if (workspaceOwnerId && event.event_type === "subscription.canceled") {
            const freeDef = await getPlanDefinition("free");
            await Subscription.findOneAndUpdate(
                { workspaceOwnerId: String(workspaceOwnerId) },
                { $set: { plan: "free", status: "cancelled", limits: freeDef.limits, features: freeDef.features, lastSyncedAt: new Date() } }
            );
        }

        return res.json({ received: true });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

// ─── Verified Safepay Webhook (Pakistan PKR, HMAC SHA-256) ────────────────────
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
    if (!verifyHmacSignature(payload, sig, webhookSecret, "sha256")) {
        return res.status(401).json({ success: false, message: "Invalid Safepay webhook signature." });
    }

    try {
        const event = JSON.parse(payload);
        const tracker = event.data?.tracker || event.tracker || event.data?.notification?.tracker;
        const meta = event.data?.metadata || event.data?.notification?.metadata || {};
        const workspaceOwnerId = meta.workspaceOwnerId;
        const planId = String(meta.planId || "pro").toLowerCase();
        const billingCycle = meta.billingCycle || "monthly";

        if (workspaceOwnerId && (event.type === "payment.succeeded" || event.data?.state === "PAID")) {
            const result = await recordVerifiedPaymentAndActivate({
                provider: "safepay",
                externalEventId: event.id || `sfpy:${tracker}:paid`,
                externalTransactionId: tracker || null,
                workspaceOwnerId,
                planId,
                billingCycle,
                amountPkr: Number(event.data?.amount || meta.amountPkr || 0) || undefined,
                currency: PRICING_CURRENCY,
                invoiceNumber: meta.invoiceNumber || event.data?.order_id,
                paymentId: meta.paymentId,
                couponCode: meta.couponCode,
                rawMetadata: event.data || {},
            });
            return res.json({ received: true, deduplicated: result.deduplicated });
        }

        if (workspaceOwnerId && (event.type === "payment.failed" || event.data?.state === "FAILED")) {
            await recordFailedPayment({
                provider: "safepay",
                externalEventId: event.id || `sfpy:${tracker}:failed`,
                externalTransactionId: tracker,
                workspaceOwnerId,
                failureReason: event.data?.message || "Safepay payment failed",
                paymentId: meta.paymentId,
            });
        }
        return res.json({ received: true });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

// ─── Public Plans & Capabilities Registry ────────────────────────────────────
router.get("/plans", async (_req, res) => {
    await seedDefaultPlans().catch(() => {});
    const plans = await getAllPlans();
    const providers = getSimpleProviderFlags();
    res.json({
        success: true,
        currency: PRICING_CURRENCY,
        durations: Object.values(BILLING_DURATIONS),
        aiCreditCosts: AI_CREDIT_COSTS,
        corePlatforms: getCorePlatformRegistry(),
        paymentGatewayConfigured: providers.safepay || providers.paddle || providers.stripe,
        providers,
        providerDetails: getPaymentProviderReadiness(),
        plans,
    });
});

// Live Checkout Price Calculator
router.post("/quote", async (req, res) => {
    try {
        const { plan = "pro", billingCycle = "monthly", couponCode = null } = req.body || {};
        const { planDef, breakdown, coupon } = await calculateQuote({ planId: plan, billingCycle, couponCode });
        res.json({
            success: true,
            plan: { id: planDef.id, name: planDef.name, isCustom: Boolean(planDef.isCustom) },
            coupon: coupon ? { code: coupon.code, discountType: coupon.discountType, discountValue: coupon.discountValue } : null,
            quote: breakdown,
        });
    } catch (err) {
        res.status(err.status || 400).json({ success: false, message: err.message });
    }
});

router.use(authMiddleware);

router.get("/subscription", authorizePermissions(PERMISSIONS.billing.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const [subscription, usage, payments, invoices] = await Promise.all([
            getOrCreateSubscription(ownerId),
            getUsageSummary(ownerId),
            Payment.find({ workspaceOwnerId: ownerId }).sort({ createdAt: -1 }).limit(25).lean(),
            Invoice.find({ workspaceOwnerId: ownerId }).sort({ createdAt: -1 }).limit(25).lean(),
        ]);
        const providers = getSimpleProviderFlags();
        res.json({
            success: true,
            currency: PRICING_CURRENCY,
            paymentGatewayConfigured: providers.safepay || providers.paddle || providers.stripe,
            providers,
            providerDetails: getPaymentProviderReadiness(),
            durations: Object.values(BILLING_DURATIONS),
            aiCreditCosts: AI_CREDIT_COSTS,
            subscription,
            usage,
            payments,
            invoices,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/usage", authorizePermissions(PERMISSIONS.billing.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const usage = await getUsageSummary(ownerId);
        res.json({ success: true, usage });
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
        const billingCycle = req.body.billingCycle || "monthly";
        const provider = String(req.body.provider || "safepay").toLowerCase();
        const couponCode = req.body.couponCode || null;
        const ownerId = resolveWorkspaceOwnerId(req.user);

        const result = await initiateCheckout({
            workspaceOwnerId: ownerId,
            planId,
            billingCycle,
            provider,
            couponCode,
            successUrl: `${envConfig.frontendUrl}/dashboard/billing?payment=success`,
            cancelUrl: `${envConfig.frontendUrl}/dashboard/billing?payment=cancelled`,
        });

        await logAudit({
            req,
            action: `billing.${provider}_checkout`,
            resourceType: "subscription",
            workspaceOwnerId: ownerId,
            metadata: { planId, billingCycle, finalAmountPkr: result.breakdown?.finalAmountPkr },
        }).catch(() => {});

        res.json({ success: true, ...result });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.post("/cancel", authorizePermissions(PERMISSIONS.billing.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const immediate = Boolean(req.body?.immediate);
        const sub = await getOrCreateSubscription(ownerId);
        if (immediate && sub.plan !== "free") {
            const freeDef = PLAN_CATALOG.free;
            sub.statusHistory.push({ fromStatus: sub.status, toStatus: "cancelled", reason: "Immediate cancellation requested by workspace owner" });
            sub.plan = "free";
            sub.status = "cancelled";
            sub.limits = freeDef.limits;
            sub.features = freeDef.features;
        } else {
            sub.cancelAtPeriodEnd = true;
        }
        sub.lastSyncedAt = new Date();
        await sub.save();

        await logAudit({
            req,
            action: immediate ? "billing.cancel_immediate" : "billing.cancel_requested",
            resourceType: "subscription",
            workspaceOwnerId: ownerId,
        });
        res.json({ success: true, subscription: sub });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/invoices", authorizePermissions(PERMISSIONS.billing.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const [sub, payments, invoices] = await Promise.all([
            getOrCreateSubscription(ownerId),
            Payment.find({ workspaceOwnerId: ownerId }).sort({ createdAt: -1 }).lean(),
            Invoice.find({ workspaceOwnerId: ownerId }).sort({ createdAt: -1 }).lean(),
        ]);
        res.json({ success: true, invoices: invoices.length ? invoices : (sub.invoices || []), payments });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
