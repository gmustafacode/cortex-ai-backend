import AdvertisingCampaign from "../../models/advertisingCampaign.model.js";
import AdvertisingMetricSnapshot from "../../models/advertisingMetricSnapshot.model.js";
import { getProviderCampaignSpec } from "../providerSpecs.js";
import { getAdProvider } from "../providers/adProvider.registry.js";
import { resolveAccountAccessContext } from "./adLaunch.service.js";

export function computeKpis({ spend = 0, impressions = 0, clicks = 0, conversions = 0, revenue = 0 }) {
    const s = Number(spend) || 0;
    const imp = Number(impressions) || 0;
    const clk = Number(clicks) || 0;
    const conv = Number(conversions) || 0;
    const rev = Number(revenue) || 0;

    return {
        spend: Number(s.toFixed(2)),
        impressions: imp,
        clicks: clk,
        conversions: conv,
        revenue: Number(rev.toFixed(2)),
        ctr: imp > 0 ? Number(((clk / imp) * 100).toFixed(2)) : 0,
        cpc: clk > 0 ? Number((s / clk).toFixed(2)) : 0,
        cpm: imp > 0 ? Number(((s / imp) * 1000).toFixed(2)) : 0,
        cpa: conv > 0 ? Number((s / conv).toFixed(2)) : null,
        roas: s > 0 && rev > 0 ? Number((rev / s).toFixed(2)) : null,
    };
}

export function validateCreativeSpec({ provider, format, primaryText, headline, headlines = [], descriptions = [], mediaUrls = [] }) {
    const spec = getProviderCampaignSpec(provider);
    if (!spec) {
        return { valid: false, status: "invalid", issues: [`Unsupported ad provider "${provider}".`] };
    }
    const issues = [];
    const text = String(primaryText || "");
    const h = String(headline || "");
    if (text.length > spec.textLimits.primaryTextMax) {
        issues.push(`Primary text (${text.length}) exceeds ${spec.label} max (${spec.textLimits.primaryTextMax}).`);
    }
    if (h.length > spec.textLimits.headlineMax) {
        issues.push(`Headline (${h.length}) exceeds ${spec.label} max (${spec.textLimits.headlineMax}).`);
    }
    const fmt = spec.formats.find((f) => f.value === format);
    if (!fmt) {
        issues.push(`Format "${format}" is unsupported on ${spec.label}.`);
    } else {
        if (fmt.requiresMedia === "image" && !mediaUrls.some((m) => m.resourceType === "image")) {
            issues.push(`Format "${fmt.label}" requires an image asset.`);
        }
        if (fmt.requiresMedia === "video" && !mediaUrls.some((m) => m.resourceType === "video")) {
            issues.push(`Format "${fmt.label}" requires a video asset.`);
        }
    }
    if (format === "responsive_search_ad") {
        if ((headlines?.filter(Boolean).length || 0) < 3) issues.push("Responsive Search Ads work best with at least 3 headlines.");
        if ((descriptions?.filter(Boolean).length || 0) < 2) issues.push("Responsive Search Ads require at least 2 descriptions.");
    }
    return {
        valid: issues.length === 0,
        status: issues.length === 0 ? "valid" : "warnings",
        issues,
    };
}

export function detectAudienceOverlap(audiences = []) {
    const findings = [];
    const seenNames = new Map();
    for (const a of audiences) {
        const key = `${a.provider}:${String(a.name || "").trim().toLowerCase()}`;
        if (seenNames.has(key)) {
            findings.push(`Duplicate audience name "${a.name}" on ${a.provider} — verify exclusion rules to avoid self-bidding overlap.`);
        } else {
            seenNames.set(key, a._id);
        }
        if (a.audienceType === "retargeting" && (!a.excludedAudienceIds || a.excludedAudienceIds.length === 0)) {
            findings.push(`Retargeting audience "${a.name}" (${a.provider}) has no converter exclusion list attached.`);
        }
    }
    return findings;
}

export async function aggregateCrossPlatformAnalytics({ workspaceOwnerId, provider = null, from = null, to = null }) {
    const filter = { workspaceOwnerId };
    if (provider && provider !== "all") filter.provider = String(provider).toLowerCase();
    if (from || to) {
        filter.syncedAt = {};
        if (from) filter.syncedAt.$gte = new Date(from);
        if (to) filter.syncedAt.$lte = new Date(to);
    }

    const snapshots = await AdvertisingMetricSnapshot.find(filter).sort({ syncedAt: -1 }).limit(500).lean();
    const campaigns = await AdvertisingCampaign.find({
        workspaceOwnerId,
        ...(provider && provider !== "all" ? { provider: String(provider).toLowerCase() } : {}),
    }).lean();

    // Never mix currencies silently! Aggregate strictly per currency & provider
    const byCurrency = {};
    const byProviderCurrency = {};

    const addBucket = (map, key, row) => {
        if (!map[key]) {
            map[key] = { spend: 0, impressions: 0, clicks: 0, conversions: 0, leads: 0, revenue: 0, rows: 0 };
        }
        map[key].spend += Number(row.spend || 0);
        map[key].impressions += Number(row.impressions || 0);
        map[key].clicks += Number(row.clicks || 0);
        map[key].conversions += Number(row.conversions || 0);
        map[key].leads += Number(row.leads || 0);
        map[key].revenue += Number(row.revenue || 0);
        map[key].rows += 1;
    };

    for (const snap of snapshots) {
        const cur = snap.currency || "USD";
        addBucket(byCurrency, cur, snap);
        addBucket(byProviderCurrency, `${snap.provider}::${cur}`, snap);
    }

    // Include live synced metricsSnapshot on campaigns only if no snapshots exist for that campaign
    const seenCampIds = new Set(snapshots.map((s) => (s.campaignId ? String(s.campaignId) : null)).filter(Boolean));
    for (const c of campaigns) {
        if (c.metricsSnapshot?.syncedAt && !seenCampIds.has(String(c._id))) {
            const cur = c.currency || "USD";
            addBucket(byCurrency, cur, c.metricsSnapshot);
            addBucket(byProviderCurrency, `${c.provider}::${cur}`, c.metricsSnapshot);
        }
    }

    const currencySummaries = Object.entries(byCurrency).map(([currency, agg]) => ({
        currency,
        ...computeKpis(agg),
        snapshotRows: agg.rows,
    }));

    const providerBreakdowns = Object.entries(byProviderCurrency).map(([key, agg]) => {
        const [prov, currency] = key.split("::");
        return { provider: prov, currency, ...computeKpis(agg), snapshotRows: agg.rows };
    });

    return {
        hasRealMetrics: currencySummaries.length > 0,
        currencyNote: "Metrics are grouped strictly by native Ad Account currency. Cortex AI never applies speculative FX conversion rates.",
        currencySummaries,
        providerBreakdowns,
        snapshots: snapshots.slice(0, 100),
        totalCampaignsConfigured: campaigns.length,
    };
}

export async function syncLiveProviderInsightsForAccount({ accountId, workspaceOwnerId }) {
    const { account, accessToken } = await resolveAccountAccessContext({
        advertisingAccountId: accountId,
        workspaceOwnerId,
    });
    const provider = getAdProvider(account.provider);
    if (!provider || typeof provider.fetchInsights !== "function") {
        const err = new Error(`${account.provider} insights synchronization is not supported or configured.`);
        err.status = 501;
        err.code = "INSIGHTS_UNSUPPORTED";
        throw err;
    }

    const rows = await provider.fetchInsights({ accessToken, account });
    const today = new Date().toISOString().slice(0, 10);
    const saved = [];

    for (const row of rows || []) {
        const spend = Number(row.spend || 0);
        const impressions = Number(row.impressions || 0);
        const clicks = Number(row.clicks || 0);
        const conversions = Number(row.conversions || 0);
        const revenue = Number(row.revenue || 0);
        const kpis = computeKpis({ spend, impressions, clicks, conversions, revenue });

        const doc = await AdvertisingMetricSnapshot.create({
            workspaceOwnerId,
            advertisingAccountId: account._id,
            provider: account.provider,
            externalCampaignId: row.campaignId || row.entityId || row.pivotValue || null,
            campaignName: row.campaignName || null,
            dateBucket: row.date || today,
            currency: account.currency || "USD",
            ...kpis,
            leads: Number(row.leads || 0),
            source: "provider_api",
            syncedAt: new Date(),
        });
        saved.push(doc);
    }
    return { provider: account.provider, syncedCount: saved.length, snapshots: saved };
}
