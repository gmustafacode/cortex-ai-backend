import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { createApp } from "../index.js";
import AdminConversation, {
    CONVERSATION_TOPICS,
    CONVERSATION_STATUSES,
} from "../models/adminConversation.model.js";
import AdminConversationMessage from "../models/adminConversationMessage.model.js";
import Notification, {
    NOTIFICATION_TYPES,
    NOTIFICATION_CATEGORIES,
    TYPE_TO_CATEGORY,
} from "../models/notification.model.js";
import NotificationPreference from "../models/notificationPreference.model.js";

function httpJson(port, method, path, body = null, headers = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request(
            {
                hostname: "127.0.0.1",
                port,
                path,
                method,
                headers: { "Content-Type": "application/json", ...headers },
            },
            (res) => {
                let data = "";
                res.on("data", (chunk) => (data += chunk));
                res.on("end", () => {
                    try {
                        resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null });
                    } catch {
                        resolve({ status: res.statusCode, body: data });
                    }
                });
            }
        );
        req.on("error", reject);
        if (body !== null) req.write(JSON.stringify(body));
        req.end();
    });
}

test("AdminConversation, AdminConversationMessage, Notification, and NotificationPreference schemas support Stage 3 Phase 2", () => {
    for (const topic of [
        "platform_approval",
        "tester_invitation",
        "api_permissions",
        "business_verification",
        "oauth_issue",
        "ad_account_access",
        "campaign_error",
        "billing_issue",
        "other",
    ]) {
        assert.ok(CONVERSATION_TOPICS.includes(topic), `Missing conversation topic ${topic}`);
    }

    for (const st of ["open", "awaiting_admin", "awaiting_user", "resolved", "closed"]) {
        assert.ok(CONVERSATION_STATUSES.includes(st), `Missing status ${st}`);
    }

    assert.deepEqual(AdminConversationMessage.schema.path("visibility").options.enum, ["public", "internal_note"]);
    assert.ok(AdminConversation.schema.path("platformAccessRequestId"));
    assert.ok(AdminConversation.schema.path("assignedAdminId"));

    for (const t of [
        "super_admin_message",
        "platform_request_update",
        "external_invitation_update",
        "oauth_event",
        "account_disconnected",
        "campaign_review",
        "campaign_rejected",
        "campaign_delivery",
        "budget_threshold",
        "spending_anomaly",
        "ai_recommendation",
        "ai_optimization_report",
        "scheduled_report",
        "webhook_failure",
        "conversion_tracking_issue",
        "billing_event",
    ]) {
        assert.ok(NOTIFICATION_TYPES.includes(t), `Missing notification type ${t}`);
        assert.ok(TYPE_TO_CATEGORY[t], `Missing category mapping for ${t}`);
    }

    assert.ok(NOTIFICATION_CATEGORIES.includes("communication"));
    assert.ok(NotificationPreference.schema.path("mutedCategories"));
    assert.ok(NotificationPreference.schema.path("budgetAlertThresholdPercent"));
});

test("Admin conversations and notification center routes fail closed when unauthenticated", async () => {
    const app = createApp();
    const server = app.listen(0);
    const port = server.address().port;

    try {
        const listConvs = await httpJson(port, "GET", "/api/admin-conversations");
        assert.equal(listConvs.status, 401);

        const createConv = await httpJson(port, "POST", "/api/admin-conversations", {
            subject: "OAuth help",
            message: "Cannot connect",
        });
        assert.equal(createConv.status, 401);

        const superConvs = await httpJson(port, "GET", "/api/super-admin/conversations");
        assert.equal(superConvs.status, 401);

        const notifPrefs = await httpJson(port, "GET", "/api/notifications/preferences");
        assert.equal(notifPrefs.status, 401);

        const notifList = await httpJson(port, "GET", "/api/notifications");
        assert.equal(notifList.status, 401);
    } finally {
        server.close();
    }
});
