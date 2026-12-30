import { metaAdsProvider } from "./metaAds.provider.js";
import { googleAdsProvider } from "./googleAds.provider.js";
import { tiktokAdsProvider } from "./tiktokAds.provider.js";
import { linkedinAdsProvider } from "./linkedinAds.provider.js";
import { xAdsProvider } from "./xAds.provider.js";
import { pinterestAdsProvider } from "./pinterestAds.provider.js";
import { snapchatAdsProvider } from "./snapchatAds.provider.js";
import { microsoftAdsProvider } from "./microsoftAds.provider.js";
import { redditAdsProvider } from "./redditAds.provider.js";

const PROVIDER_REGISTRY = new Map();

export function registerAdProvider(provider) {
    if (!provider || !provider.key) {
        throw new Error("Ad provider must define a unique key.");
    }
    PROVIDER_REGISTRY.set(String(provider.key).toLowerCase(), provider);
}

for (const p of [
    metaAdsProvider,
    googleAdsProvider,
    tiktokAdsProvider,
    linkedinAdsProvider,
    xAdsProvider,
    pinterestAdsProvider,
    snapchatAdsProvider,
    microsoftAdsProvider,
    redditAdsProvider,
]) {
    registerAdProvider(p);
}

export function getAdProvider(key) {
    return PROVIDER_REGISTRY.get(String(key || "").toLowerCase().trim()) || null;
}

export function getAllAdProvidersSummary() {
    return Array.from(PROVIDER_REGISTRY.values()).map((p) => ({
        key: p.key,
        label: p.label,
        company: p.company,
        authType: p.authType,
        apiVersion: p.apiVersion,
        configured: Boolean(p.isConfigured()),
        redirectUri: typeof p.getRedirectUri === "function" ? p.getRedirectUri() : null,
        envVars: p.envVars || [],
        approvalRequirements: p.approvalRequirements || "",
        capabilities: p.capabilities || {},
    }));
}
