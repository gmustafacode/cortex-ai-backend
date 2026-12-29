import assert from "node:assert/strict";
import test from "node:test";
import {
    ROLES,
    PLATFORM_ROLES,
    ROLE_PERMISSIONS,
    hasPermission,
    isPlatformRole,
    effectivePermissions,
    canAssignRole,
    ROLE_DESCRIPTIONS,
    ASSIGNABLE_ROLES,
    resolveWorkspaceOwnerId,
} from "../lib/rbac.js";
import {
    authorizePermissions,
    authorizeRoles,
    verifyWorkspaceAccess,
    validateRoleAssignment,
} from "../middleware/rbac.js";

function fakeRes() {
    const res = { statusCode: null, body: null };
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (body) => { res.body = body; return res; };
    return res;
}

function makeUser(overrides = {}) {
    return { _id: "user-1", role: "ADMIN", status: "active", workspace: { owner: "user-1" }, ...overrides };
}

test("only SUPER_ADMIN and ADMIN exist with descriptions and bundles", () => {
    assert.deepEqual(Object.values(ROLES), ["SUPER_ADMIN", "ADMIN"]);
    for (const role of Object.values(ROLES)) {
        assert.ok(ROLE_DESCRIPTIONS[role]);
        assert.ok(ROLE_PERMISSIONS[role].length > 0);
        assert.ok(Array.isArray(ASSIGNABLE_ROLES[role]));
    }
});

test("only SUPER_ADMIN is a cross-workspace platform role", () => {
    assert.deepEqual(PLATFORM_ROLES, ["SUPER_ADMIN"]);
    assert.equal(isPlatformRole("SUPER_ADMIN"), true);
    assert.equal(isPlatformRole("ADMIN"), false);
    assert.equal(isPlatformRole("GHOST"), false);
});

test("permission bundles enforce strict least privilege", () => {
    assert.equal(hasPermission("SUPER_ADMIN", "platform.manage"), true);
    assert.equal(hasPermission("SUPER_ADMIN", "users.manage_roles"), true);
    assert.equal(hasPermission("SUPER_ADMIN", "audit.read"), true);

    assert.equal(hasPermission("ADMIN", "content.create"), true);
    assert.equal(hasPermission("ADMIN", "content.approve"), true);
    assert.equal(hasPermission("ADMIN", "analytics.read"), true);
    assert.equal(hasPermission("ADMIN", "platform.manage"), false);
    assert.equal(hasPermission("ADMIN", "users.manage_roles"), false);
    assert.equal(hasPermission("ADMIN", "business.delete"), false);
    assert.equal(hasPermission("ADMIN", "social_accounts.manage"), false);
    assert.equal(hasPermission("ADMIN", "audit.read"), false);
});

test("authorizeRoles and authorizePermissions fail closed on unknown roles", () => {
    const res1 = fakeRes();
    let called1 = false;
    authorizeRoles("SUPER_ADMIN", "ADMIN")({ user: makeUser({ role: "GHOST" }) }, res1, () => { called1 = true; });
    assert.equal(called1, false);
    assert.equal(res1.statusCode, 403);
    assert.equal(res1.body.code, "FORBIDDEN_ROLE");

    const res2 = fakeRes();
    let called2 = false;
    authorizePermissions("content.read")({ user: makeUser({ role: "UNKNOWN" }) }, res2, () => { called2 = true; });
    assert.equal(called2, false);
    assert.equal(res2.statusCode, 403);
    assert.equal(res2.body.code, "FORBIDDEN_PERMISSION");

    assert.deepEqual(effectivePermissions({ role: "GHOST" }), { role: null, permissions: [] });
});

test("verifyWorkspaceAccess enforces strict tenant isolation for ADMIN", () => {
    const mw = verifyWorkspaceAccess({ field: "ownerId" });

    // Own workspace allowed
    let ownAllowed = false;
    mw({ user: makeUser({ _id: "u1", workspace: { owner: "u1" } }), params: { ownerId: "u1" }, body: {}, query: {} }, fakeRes(), () => { ownAllowed = true; });
    assert.equal(ownAllowed, true);

    // Other workspace DENIED for ADMIN (concealed with 404)
    const crossRes = fakeRes();
    let crossAllowed = false;
    mw({ user: makeUser({ _id: "u1", role: "ADMIN", workspace: { owner: "u1" } }), params: { ownerId: "u2" }, body: {}, query: {} }, crossRes, () => { crossAllowed = true; });
    assert.equal(crossAllowed, false);
    assert.equal(crossRes.statusCode, 404);
    assert.equal(crossRes.body.code, "WORKSPACE_NOT_FOUND");

    // Other workspace ALLOWED only for SUPER_ADMIN
    let saAllowed = false;
    mw({ user: makeUser({ _id: "sa", role: "SUPER_ADMIN", workspace: { owner: "sa" } }), params: { ownerId: "u2" }, body: {}, query: {} }, fakeRes(), () => { saAllowed = true; });
    assert.equal(saAllowed, true);
});

test("validateRoleAssignment prevents ADMIN from escalating to SUPER_ADMIN", () => {
    assert.equal(canAssignRole("SUPER_ADMIN", "ADMIN"), true);
    assert.equal(canAssignRole("SUPER_ADMIN", "SUPER_ADMIN"), true);
    assert.equal(canAssignRole("ADMIN", "ADMIN"), true);
    assert.equal(canAssignRole("ADMIN", "SUPER_ADMIN"), false);

    assert.equal(validateRoleAssignment({ user: makeUser({ role: "ADMIN" }) }, "SUPER_ADMIN").ok, false);
    assert.equal(validateRoleAssignment({ user: makeUser({ role: "ADMIN" }) }, "VIEWER").ok, false);
    assert.equal(validateRoleAssignment({ user: makeUser({ role: "SUPER_ADMIN" }) }, "ADMIN").ok, true);
});

test("resolveWorkspaceOwnerId handles self and assigned workspace", () => {
    assert.equal(resolveWorkspaceOwnerId({ _id: "abc", workspace: { owner: "self" } }), "abc");
    assert.equal(resolveWorkspaceOwnerId({ _id: "member", workspace: { owner: "owner1" } }), "owner1");
    assert.equal(resolveWorkspaceOwnerId({ _id: "solo" }), "solo");
});
