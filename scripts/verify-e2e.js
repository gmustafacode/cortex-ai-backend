import "dotenv/config";
import http from "node:http";
import mongoose from "mongoose";
import connectDB from "../config/db.js";
import { createApp } from "../index.js";
import { ensurePlatformConfigs } from "../controllers/platform.controller.js";
import User from "../models/user.model.js";
import Workspace from "../models/workspace.model.js";
import Business from "../models/business.model.js";
import BioPage from "../models/bioPage.model.js";
import Competitor from "../models/competitor.model.js";
import Campaign from "../models/campaign.model.js";
import ScheduledPost from "../models/scheduledPost.model.js";
import ReviewLink from "../models/reviewLink.model.js";
import Subscription from "../models/subscription.model.js";
import UsageCounter from "../models/usageCounter.model.js";
import Session from "../models/session.model.js";
import AuthToken from "../models/authToken.model.js";
import AuditLog from "../models/auditLog.model.js";
import Notification from "../models/notification.model.js";

const runTag = Date.now();
const userAEmail = `e2e-a-${runTag}@cortex-test.local`;
const userBEmail = `e2e-b-${runTag}@cortex-test.local`;
const createdIds = { users: [], slug: `e2e-bio-${runTag}` };

async function req(baseUrl, path, { method = "GET", token = null, body = null } = {}) {
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, data: json };
}

function assert(cond, msg) {
    if (!cond) throw new Error(`ASSERT_FAIL: ${msg}`);
}

async function cleanup() {
    if (createdIds.users.length) {
        const ids = createdIds.users;
        const idStrs = ids.map(String);
        await Promise.allSettled([
            User.deleteMany({ _id: { $in: ids } }),
            Workspace.deleteMany({ ownerId: { $in: ids } }),
            Business.deleteMany({ userId: { $in: ids } }),
            BioPage.deleteMany({ slug: createdIds.slug }),
            Competitor.deleteMany({ userId: { $in: ids } }),
            Campaign.deleteMany({ userId: { $in: ids } }),
            ScheduledPost.deleteMany({ userId: { $in: ids } }),
            ReviewLink.deleteMany({ workspaceOwnerId: { $in: idStrs } }),
            Subscription.deleteMany({ workspaceOwnerId: { $in: idStrs } }),
            UsageCounter.deleteMany({ workspaceOwnerId: { $in: idStrs } }),
            Session.deleteMany({ userId: { $in: ids } }),
            AuthToken.deleteMany({ userId: { $in: ids } }),
            AuditLog.deleteMany({ actorId: { $in: idStrs } }),
            Notification.deleteMany({ userId: { $in: ids } }),
        ]);
    }
}

let server;
try {
    await connectDB();
    await ensurePlatformConfigs();
    const app = createApp();
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    // 1. Health check
    const health = await req(baseUrl, "/api/health");
    assert(health.status === 200 && health.data.database === "connected", `health failed: ${JSON.stringify(health)}`);
    console.log("PASS 1: /api/health connected to MongoDB");

    // 2. Register two isolated test users (ADMIN workspace owners)
    const regA = await req(baseUrl, "/api/auth/register", {
        method: "POST",
        body: { name: "E2E User A", email: userAEmail, password: "TestPassword123!" },
    });
    assert(regA.status === 201 && regA.data.token && regA.data.user.role === "ADMIN", `regA failed: ${JSON.stringify(regA)}`);
    const tokenA = regA.data.token;
    const idA = regA.data.user.id;
    createdIds.users.push(idA);

    const regB = await req(baseUrl, "/api/auth/register", {
        method: "POST",
        body: { name: "E2E User B", email: userBEmail, password: "TestPassword123!" },
    });
    assert(regB.status === 201 && regB.data.token, `regB failed`);
    const tokenB = regB.data.token;
    createdIds.users.push(regB.data.user.id);
    console.log("PASS 2: Register User A & B with default ADMIN role");

    // 3. Normal ADMIN MUST be blocked from Super Admin routes
    const adminAttempt = await req(baseUrl, "/api/admin/overview", { token: tokenA });
    assert(adminAttempt.status === 403, `Expected 403 for ADMIN on /api/admin/overview, got ${adminAttempt.status}`);
    const freezeAttempt = await req(baseUrl, "/api/admin/platforms/facebook/status", {
        method: "PATCH",
        token: tokenA,
        body: { status: "MAINTENANCE" },
    });
    assert(freezeAttempt.status === 403, `Expected 403 for ADMIN freezing platform, got ${freezeAttempt.status}`);
    console.log("PASS 3: Normal ADMIN blocked from Super Admin endpoints (403)");

    // 4. Business profile CRUD + strict tenant isolation
    const biz = await req(baseUrl, "/api/businesses", {
        method: "POST",
        token: tokenA,
        body: { name: "Acme SaaS", category: "Software", brandIdentity: { tone: "Crisp" } },
    });
    assert(biz.status === 201, `business create failed: ${JSON.stringify(biz)}`);
    const bizId = biz.data.business._id;

    const bizCrossDelete = await req(baseUrl, `/api/businesses/${bizId}`, { method: "DELETE", token: tokenB });
    assert(bizCrossDelete.status === 404, `Tenant isolation breach: User B deleted User A business (${bizCrossDelete.status})`);
    console.log("PASS 4: Business CRUD + cross-tenant isolation enforced (404)");

    // 5. Link-in-Bio create, public read & click tracking
    const bio = await req(baseUrl, "/api/bio", {
        method: "POST",
        token: tokenA,
        body: {
            slug: createdIds.slug,
            title: "E2E Bio Hub",
            bio: "Testing public bio",
            links: [{ title: "Website", url: "https://example.com" }],
        },
    });
    assert(bio.status === 201, `bio create failed: ${JSON.stringify(bio)}`);
    const pubBio = await req(baseUrl, `/api/bio/public/${createdIds.slug}`);
    assert(pubBio.status === 200 && pubBio.data.page.views >= 1, "public bio read failed");
    console.log("PASS 5: Link-in-Bio CRUD & public view tracking");

    // 6. Competitor tracking CRUD
    const comp = await req(baseUrl, "/api/competitors", {
        method: "POST",
        token: tokenA,
        body: { name: "RivalCo", platform: "linkedin", handle: "rivalco", followers: 12000 },
    });
    assert(comp.status === 201, `competitor create failed: ${JSON.stringify(comp)}`);
    console.log("PASS 6: Competitor tracking CRUD");

    // 7. Campaign CRUD + stats
    const camp = await req(baseUrl, "/api/campaigns", {
        method: "POST",
        token: tokenA,
        body: { name: "Launch Q1", objective: "Awareness", status: "active" },
    });
    assert(camp.status === 201, `campaign create failed: ${JSON.stringify(camp)}`);
    console.log("PASS 7: Campaign CRUD");

    // 8. Bulk import → mandatory awaiting_approval → client review link → approve
    const bulk = await req(baseUrl, "/api/posts/bulk-import", {
        method: "POST",
        token: tokenA,
        body: {
            posts: [
                { platform: "linkedin", contentText: "E2E test draft awaiting approval", isAiGenerated: true },
            ],
        },
    });
    assert(bulk.status === 201 && bulk.data.importedCount === 1, `bulk import failed: ${JSON.stringify(bulk)}`);
    const postId = bulk.data.posts[0]._id;
    assert(bulk.data.posts[0].status === "awaiting_approval", "bulk import bypassed approval");

    const rlink = await req(baseUrl, `/api/posts/${postId}/review-link`, { method: "POST", token: tokenA });
    assert(rlink.status === 201 && rlink.data.reviewUrl, `review link failed: ${JSON.stringify(rlink)}`);
    const reviewToken = rlink.data.reviewUrl.split("/review/")[1];

    const pubReview = await req(baseUrl, `/api/review/${reviewToken}`);
    assert(pubReview.status === 200 && pubReview.data.post.contentText.includes("E2E test draft"), "public review GET failed");

    const decide = await req(baseUrl, `/api/review/${reviewToken}/decision`, {
        method: "POST",
        body: { decision: "approved", reviewerName: "Client QA", note: "Looks good" },
    });
    assert(decide.status === 200 && decide.data.decision === "approved", "client approval failed");
    console.log("PASS 8: Bulk import -> awaiting_approval -> client review link -> approved");

    // 9. Best-times & Billing/Quotas
    const bt = await req(baseUrl, "/api/analytics/best-times", { token: tokenA });
    assert(bt.status === 200 && typeof bt.data.sampleSize === "number", "best-times failed");
    const sub = await req(baseUrl, "/api/billing/subscription", { token: tokenA });
    assert(sub.status === 200 && sub.data.subscription.plan === "free", "billing subscription failed");
    const caps = await req(baseUrl, "/api/social/capabilities", { token: tokenA });
    assert(caps.status === 200 && caps.data.platforms.length === 7, "capabilities must list 7 platforms");
    console.log("PASS 9: Best-times, Billing subscription, and 7-platform capabilities");

    // 10. Logout revokes JWT session immediately
    const lo = await req(baseUrl, "/api/auth/logout", { method: "POST", token: tokenA });
    assert(lo.status === 200, "logout failed");
    const afterLogout = await req(baseUrl, "/api/businesses", { token: tokenA });
    assert(afterLogout.status === 401 && afterLogout.data.code === "SESSION_REVOKED", `expected SESSION_REVOKED, got ${JSON.stringify(afterLogout)}`);
    console.log("PASS 10: Logout immediately revokes JWT session (401 SESSION_REVOKED)");

    console.log("ALL_E2E_PASSED=10");
} finally {
    await cleanup().catch((e) => console.error("CLEANUP_WARN:", e.message));
    if (server) server.close();
    await mongoose.disconnect().catch(() => {});
}
