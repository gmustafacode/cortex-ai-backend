import crypto from "crypto";
import axios from "axios";
import Subscription from "../models/subscription.model.js";
import Payment from "../models/payment.model.js";
import Invoice from "../models/invoice.model.js";
import Coupon from "../models/coupon.model.js";
import WebhookEvent from "../models/webhookEvent.model.js";
import { safeEqual } from "../utils/encryption.js";
import {
    PRICING_CURRENCY,
    BILLING_DURATIONS,
    calculateBillingPrice,
    buildPlanSnapshot,
} from "../config/pricing.config.js";
import { getPlanDefinition, getOrCreateSubscription } from "./quota.service.js";

/**
 * Payment Provider Readiness & Adapter Registry.
 * Evaluates local PKR checkout readiness honestly:
 * - Safepay (PKR local cards/wallets, primary recommended gateway for Pakistan businesses)
 * - Paddle (International Merchant of Record)
 * - Stripe (International cards)
 */
export function getPaymentProviderReadiness() {
    return {
        safepay: {
            id: "safepay",
            name: "Safepay (Pakistan PKR)",
            configured: Boolean(process.env.SAFEPAY_API_KEY && process.env.SAFEPAY_WEBHOOK_SECRET),
            supportsPkr: true,
            paymentMethods: ["Pakistani Visa/Mastercard", "Local Bank / Debit", "Mobile Wallets (via Safepay Checkout)"],
            recurringSupport: "Checkout tokenization / invoice-driven renewal; native subscriptions depend on Safepay merchant enablement.",
            missingKeys: [
                !process.env.SAFEPAY_API_KEY ? "SAFEPAY_API_KEY" : null,
                !process.env.SAFEPAY_WEBHOOK_SECRET ? "SAFEPAY_WEBHOOK_SECRET" : null,
            ].filter(Boolean),
        },
        paddle: {
            id: "paddle",
            name: "Paddle (Merchant of Record)",
            configured: Boolean(process.env.PADDLE_API_KEY && process.env.PADDLE_WEBHOOK_SECRET),
            supportsPkr: false,
            paymentMethods: ["International Cards", "PayPal", "Apple Pay"],
            recurringSupport: "Native recurring SaaS subscriptions + MoR tax handling.",
            missingKeys: [
                !process.env.PADDLE_API_KEY ? "PADDLE_API_KEY" : null,
                !process.env.PADDLE_WEBHOOK_SECRET ? "PADDLE_WEBHOOK_SECRET" : null,
            ].filter(Boolean),
        },
        stripe: {
            id: "stripe",
            name: "Stripe",
            configured: Boolean(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_WEBHOOK_SECRET),
            supportsPkr: true,
            paymentMethods: ["International Visa/Mastercard (PKR/USD presentment)"],
            recurringSupport: "Native subscriptions, webhooks, refunds (not directly onboardable for Pakistan entities without foreign entity).",
            missingKeys: [
                !process.env.STRIPE_SECRET_KEY ? "STRIPE_SECRET_KEY" : null,
                !process.env.STRIPE_WEBHOOK_SECRET ? "STRIPE_WEBHOOK_SECRET" : null,
            ].filter(Boolean),
        },
    };
}

export function getSimpleProviderFlags() {
    const r = getPaymentProviderReadiness();
    return {
        safepay: r.safepay.configured,
        paddle: r.paddle.configured,
        stripe: r.stripe.configured,
    };
}

async function generateInvoiceNumber() {
    const count = await Invoice.countDocuments({}).catch(() => 0);
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    return `CX-${stamp}-${String(count + 1).padStart(4, "0")}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
}

export async function calculateQuote({ planId, billingCycle = "monthly", couponCode = null, customPricePkr = null }) {
    const planDef = await getPlanDefinition(planId);
    if (!planDef || planDef.id !== String(planId).toLowerCase()) {
        throw Object.assign(new Error(`Invalid plan "${planId}".`), { status: 400 });
    }
    if (!BILLING_DURATIONS[billingCycle]) {
        throw Object.assign(new Error(`Invalid billing duration "${billingCycle}".`), { status: 400 });
    }

    let coupon = null;
    if (couponCode) {
        const cleanCode = String(couponCode).trim().toUpperCase();
        coupon = await Coupon.findOne({ code: cleanCode, isActive: true }).lean();
        if (!coupon) throw Object.assign(new Error("Coupon not found or inactive."), { status: 404 });
        if (coupon.expiresAt && new Date(coupon.expiresAt) < new Date()) {
            throw Object.assign(new Error("Coupon has expired."), { status: 400 });
        }
        if (coupon.maxRedemptions && coupon.redeemedCount >= coupon.maxRedemptions) {
            throw Object.assign(new Error("Coupon redemption limit reached."), { status: 400 });
        }
        if (Array.isArray(coupon.applicablePlans) && coupon.applicablePlans.length > 0 && !coupon.applicablePlans.includes(planDef.id)) {
            throw Object.assign(new Error(`Coupon is not applicable to ${planDef.name}.`), { status: 400 });
        }
    }

    const baseMonthly = planDef.priceMonthlyPkr ?? Math.round((planDef.priceMonthlyCents || 0) / 100);
    const breakdown = calculateBillingPrice(baseMonthly, billingCycle, { customPricePkr, coupon });
    return { planDef, coupon, breakdown };
}

/**
 * Initiates a payment checkout via configured provider adapter (Safepay / Paddle / Stripe).
 * Fails closed when credentials are missing. Never activates a paid plan before verified payment.
 */
export async function initiateCheckout({ workspaceOwnerId, planId, billingCycle = "monthly", provider = "safepay", couponCode = null, successUrl, cancelUrl }) {
    const { planDef, coupon, breakdown } = await calculateQuote({ planId, billingCycle, couponCode });
    if (planDef.isCustom) {
        throw Object.assign(new Error("Enterprise plans use custom negotiated pricing. Contact sales or have a Super Admin assign your contract."), {
            status: 400,
            code: "ENTERPRISE_CUSTOM_REQUIRED",
        });
    }

    const ownerKey = String(workspaceOwnerId);
    const existingSub = await getOrCreateSubscription(ownerKey);
    const providers = getPaymentProviderReadiness();

    // Free plan self-switch (zero charge)
    if (planDef.id === "free" && breakdown.finalAmountPkr === 0) {
        const snapshot = buildPlanSnapshot(planDef, "monthly");
        existingSub.statusHistory.push({ fromStatus: existingSub.status, toStatus: "free", reason: "Switched to Free plan" });
        existingSub.plan = "free";
        existingSub.status = "free";
        existingSub.billingCycle = "monthly";
        existingSub.limits = planDef.limits;
        existingSub.features = planDef.features;
        existingSub.planSnapshot = snapshot;
        existingSub.lastSyncedAt = new Date();
        await existingSub.save();
        return { immediateFreeSwitch: true, subscription: existingSub, breakdown };
    }

    const prov = String(provider || "safepay").toLowerCase();
    const provInfo = providers[prov];
    if (!provInfo) {
        throw Object.assign(new Error(`Unsupported payment provider "${prov}".`), { status: 400 });
    }
    if (!provInfo.configured) {
        throw Object.assign(new Error(`${provInfo.name} is not configured (${provInfo.missingKeys.join(", ")} missing).`), {
            status: 503,
            code: `${prov.toUpperCase()}_NOT_CONFIGURED`,
        });
    }

    const invoiceNumber = await generateInvoiceNumber();
    const snapshot = buildPlanSnapshot(planDef, billingCycle);

    const paymentDoc = await Payment.create({
        workspaceOwnerId: ownerKey,
        provider: prov,
        planId: planDef.id,
        billingCycle,
        amountPkr: breakdown.finalAmountPkr,
        amountCents: breakdown.finalAmountPkr * 100,
        currency: PRICING_CURRENCY,
        status: "pending",
        couponCode: coupon?.code || null,
        discountPkr: breakdown.discountAmountPkr + breakdown.couponDiscountPkr,
        discountCents: (breakdown.discountAmountPkr + breakdown.couponDiscountPkr) * 100,
        taxPkr: breakdown.taxAmountPkr,
        invoiceNumber,
        planSnapshot: snapshot,
        metadata: { originalTotalPkr: breakdown.originalTotalPkr, baseMonthlyPkr: breakdown.baseMonthlyPkr },
    });

    const invoiceDoc = await Invoice.create({
        invoiceNumber,
        workspaceOwnerId: ownerKey,
        subscriptionId: String(existingSub._id),
        paymentId: String(paymentDoc._id),
        provider: prov,
        planId: planDef.id,
        planName: planDef.name,
        billingCycle,
        currency: PRICING_CURRENCY,
        baseMonthlyPkr: breakdown.baseMonthlyPkr,
        originalTotalPkr: breakdown.originalTotalPkr,
        discountPercent: breakdown.discountPercent,
        discountAmountPkr: breakdown.discountAmountPkr,
        couponCode: coupon?.code || null,
        couponDiscountPkr: breakdown.couponDiscountPkr,
        taxRatePercent: breakdown.taxRatePercent,
        taxAmountPkr: breakdown.taxAmountPkr,
        finalAmountPkr: breakdown.finalAmountPkr,
        status: "open",
        periodStart: new Date(breakdown.startDate),
        periodEnd: new Date(breakdown.renewalDate),
        planSnapshot: snapshot,
    });

    // If user is currently Free, mark pending_payment (if already active paid plan, preserve existing active plan until webhook payment confirms!)
    if (existingSub.plan === "free" && existingSub.status === "free") {
        existingSub.status = "pending_payment";
        await existingSub.save().catch(() => {});
    }

    if (prov === "safepay") {
        const isSandbox = process.env.SAFEPAY_SANDBOX !== "false";
        const base = isSandbox ? "https://sandbox.api.getsafepay.com" : "https://api.getsafepay.com";
        const checkoutOrigin = isSandbox ? "https://sandbox.api.getsafepay.com" : "https://getsafepay.com";
        const initRes = await axios.post(
            `${base}/order/v1/init`,
            {
                client: process.env.SAFEPAY_PUBLIC_KEY || process.env.SAFEPAY_API_KEY,
                amount: breakdown.finalAmountPkr,
                currency: PRICING_CURRENCY,
                environment: isSandbox ? "sandbox" : "production",
                order_id: invoiceNumber,
                metadata: {
                    workspaceOwnerId: ownerKey,
                    planId: planDef.id,
                    billingCycle,
                    invoiceNumber,
                    paymentId: String(paymentDoc._id),
                    couponCode: coupon?.code || undefined,
                },
            },
            {
                headers: { "Content-Type": "application/json", "X-SFPY-MERCHANT-SECRET": process.env.SAFEPAY_API_KEY },
                timeout: 15000,
            }
        );

        const tracker = initRes.data?.data?.token || initRes.data?.token;
        if (!tracker) {
            paymentDoc.status = "failed";
            paymentDoc.failureReason = "Safepay did not return a tracker token.";
            await paymentDoc.save();
            throw Object.assign(new Error("Safepay did not return a checkout tracker."), { status: 502 });
        }

        paymentDoc.externalTransactionId = tracker;
        await paymentDoc.save();

        const qs = new URLSearchParams({
            env: isSandbox ? "sandbox" : "production",
            beacon: tracker,
            source: "custom",
            order_id: invoiceNumber,
            redirect_url: successUrl,
            cancel_url: cancelUrl,
        });
        return {
            provider: "safepay",
            tracker,
            invoiceNumber,
            invoiceId: String(invoiceDoc._id),
            paymentId: String(paymentDoc._id),
            checkoutUrl: `${checkoutOrigin}/checkout/pay?${qs.toString()}`,
            breakdown,
        };
    }

    if (prov === "paddle") {
        const priceId = billingCycle === "yearly"
            ? (planDef.providerIds?.paddleYearlyPriceId || process.env[`PADDLE_PRICE_${planDef.id.toUpperCase()}_YEARLY`])
            : (planDef.providerIds?.paddleMonthlyPriceId || process.env[`PADDLE_PRICE_${planDef.id.toUpperCase()}_MONTHLY`]);
        if (!priceId) {
            paymentDoc.status = "failed";
            paymentDoc.failureReason = `Missing Paddle price ID for ${planDef.id}`;
            await paymentDoc.save();
            throw Object.assign(new Error(`Configure Paddle Price ID for ${planDef.id} (${billingCycle}).`), {
                status: 501,
                code: "PADDLE_PRICE_ID_REQUIRED",
            });
        }
        const paddleBase = process.env.PADDLE_SANDBOX === "true" ? "https://sandbox-api.paddle.com" : "https://api.paddle.com";
        const txRes = await axios.post(
            `${paddleBase}/transactions`,
            {
                items: [{ price_id: priceId, quantity: 1 }],
                custom_data: { workspaceOwnerId: ownerKey, planId: planDef.id, billingCycle, invoiceNumber, paymentId: String(paymentDoc._id) },
            },
            { headers: { Authorization: `Bearer ${process.env.PADDLE_API_KEY}`, "Content-Type": "application/json" } }
        );
        const txId = txRes.data?.data?.id;
        paymentDoc.externalTransactionId = txId || null;
        await paymentDoc.save();
        return {
            provider: "paddle",
            transactionId: txId,
            invoiceNumber,
            checkoutUrl: txRes.data?.data?.checkout?.url || null,
            breakdown,
        };
    }

    throw Object.assign(new Error(`Stripe PKR price ID wiring incomplete for ${planDef.id}. Configure STRIPE_PRICE_${planDef.id.toUpperCase()}.`), {
        status: 501,
        code: "STRIPE_PRICE_ID_REQUIRED",
    });
}

/**
 * Idempotently activates or updates a subscription strictly AFTER verified payment webhook/reconciliation.
 */
export async function recordVerifiedPaymentAndActivate({
    provider,
    externalEventId,
    externalTransactionId = null,
    workspaceOwnerId,
    planId,
    billingCycle = "monthly",
    amountPkr,
    currency = "PKR",
    invoiceNumber = null,
    paymentId = null,
    couponCode = null,
    rawMetadata = {},
}) {
    // 1. Strict deduplication across webhooks
    if (externalEventId) {
        try {
            await WebhookEvent.create({
                provider,
                eventId: String(externalEventId),
                eventType: "payment.succeeded",
                signatureVerified: true,
                status: "processed",
                workspaceOwnerId: String(workspaceOwnerId),
                payloadSummary: { planId, billingCycle, amountPkr, currency },
            });
        } catch (err) {
            if (err?.code === 11000) {
                return { deduplicated: true };
            }
            throw err;
        }
    }

    const planDef = await getPlanDefinition(planId);
    const sub = await getOrCreateSubscription(workspaceOwnerId);
    const now = new Date();
    const months = BILLING_DURATIONS[billingCycle]?.months || 1;
    const periodStart = now;
    const periodEnd = new Date(now);
    periodEnd.setUTCMonth(periodEnd.getUTCMonth() + months);

    const snapshot = buildPlanSnapshot(planDef, billingCycle);
    const invNo = invoiceNumber || await generateInvoiceNumber();

    // Update or create Payment
    let payment = paymentId ? await Payment.findById(paymentId) : null;
    if (!payment && externalTransactionId) {
        payment = await Payment.findOne({ provider, externalTransactionId });
    }
    if (payment) {
        payment.status = "paid";
        payment.paidAt = now;
        payment.externalEventId = externalEventId || payment.externalEventId;
        payment.amountPkr = Number(amountPkr ?? payment.amountPkr ?? snapshot.finalAmountPkr);
        payment.amountCents = payment.amountPkr * 100;
        await payment.save();
    } else {
        payment = await Payment.create({
            workspaceOwnerId: String(workspaceOwnerId),
            provider,
            externalEventId: externalEventId || undefined,
            externalTransactionId,
            planId: planDef.id,
            billingCycle,
            amountPkr: Number(amountPkr ?? snapshot.finalAmountPkr),
            amountCents: Number(amountPkr ?? snapshot.finalAmountPkr) * 100,
            currency: String(currency || "PKR").toUpperCase(),
            status: "paid",
            invoiceNumber: invNo,
            planSnapshot: snapshot,
            metadata: rawMetadata,
            paidAt: now,
        });
    }

    await Invoice.findOneAndUpdate(
        { invoiceNumber: invNo },
        {
            $set: { status: "paid", paidAt: now, periodStart, periodEnd, paymentId: String(payment._id) },
            $setOnInsert: {
                invoiceNumber: invNo,
                workspaceOwnerId: String(workspaceOwnerId),
                subscriptionId: String(sub._id),
                provider,
                planId: planDef.id,
                planName: planDef.name,
                billingCycle,
                currency: PRICING_CURRENCY,
                finalAmountPkr: payment.amountPkr,
                planSnapshot: snapshot,
            },
        },
        { upsert: true }
    );

    if (couponCode) {
        await Coupon.updateOne({ code: String(couponCode).toUpperCase() }, { $inc: { redeemedCount: 1 } }).catch(() => {});
    }

    sub.statusHistory.push({
        fromStatus: sub.status,
        toStatus: "active",
        reason: `Verified ${provider} payment (${invNo}) for ${planDef.name} (${billingCycle})`,
        at: now,
    });
    sub.plan = planDef.id;
    sub.status = "active";
    sub.billingCycle = billingCycle;
    sub.subscriptionSource = "payment";
    sub.paymentProvider = provider;
    sub.currency = PRICING_CURRENCY;
    sub.currentPeriodStart = periodStart;
    sub.currentPeriodEnd = periodEnd;
    sub.billingAnchorDate = periodStart;
    sub.gracePeriodEndsAt = null;
    sub.cancelAtPeriodEnd = false;
    sub.isComplimentary = false;
    sub.limits = planDef.limits;
    sub.features = planDef.features;
    sub.allowedPlatforms = planDef.allowedPlatforms || sub.allowedPlatforms;
    sub.planSnapshot = snapshot;
    sub.lastSyncedAt = now;
    sub.invoices.push({
        invoiceNumber: invNo,
        amountPkr: payment.amountPkr,
        amountCents: payment.amountCents,
        currency: PRICING_CURRENCY,
        status: "paid",
        externalId: externalTransactionId,
        issuedAt: now,
    });
    await sub.save();

    return { deduplicated: false, subscription: sub, payment, invoiceNumber: invNo };
}

export async function recordFailedPayment({ provider, externalEventId, externalTransactionId = null, workspaceOwnerId = null, failureReason = "Payment failed", paymentId = null }) {
    if (externalEventId) {
        try {
            await WebhookEvent.create({
                provider,
                eventId: String(externalEventId),
                eventType: "payment.failed",
                signatureVerified: true,
                status: "processed",
                workspaceOwnerId: workspaceOwnerId ? String(workspaceOwnerId) : null,
                payloadSummary: { failureReason },
            });
        } catch (err) {
            if (err?.code === 11000) return { deduplicated: true };
        }
    }

    if (paymentId) {
        await Payment.findByIdAndUpdate(paymentId, { $set: { status: "failed", failureReason } }).catch(() => {});
    } else if (externalTransactionId) {
        await Payment.updateOne({ provider, externalTransactionId }, { $set: { status: "failed", failureReason } }).catch(() => {});
    }

    // Move renewing paid subscriptions to past_due + 3 day grace period, NEVER promote free -> paid
    if (workspaceOwnerId) {
        const sub = await getOrCreateSubscription(workspaceOwnerId);
        if (sub.plan !== "free" && sub.status === "active") {
            const graceEnd = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
            sub.statusHistory.push({ fromStatus: sub.status, toStatus: "past_due", reason: failureReason, at: new Date() });
            sub.status = "past_due";
            sub.gracePeriodEndsAt = graceEnd;
            await sub.save();
        }
    }

    return { recorded: true };
}

export function verifyHmacSignature(payloadString, signature, secret, algorithm = "sha256") {
    if (!signature || !secret) return false;
    const expected = crypto.createHmac(algorithm, secret).update(payloadString).digest("hex");
    return safeEqual(expected, String(signature));
}
