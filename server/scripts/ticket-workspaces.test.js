import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveTicketWorkspace,
  resolveWorkspaceScope,
  resolvePublicRequestWorkspace,
  isLegacyUnclassifiedWorkspace
} from "../src/ticket-workspaces.js";

test("single-workspace organizations resolve their only enabled workspace", () => {
  assert.deepEqual(resolveTicketWorkspace({ operatingMode: "internal" }), { ok: true, workspace: "internal" });
  assert.deepEqual(resolveTicketWorkspace({ operatingMode: "service_provider" }), { ok: true, workspace: "external" });
});

test("single-workspace organizations reject attempts to create in a disabled workspace", () => {
  assert.equal(resolveTicketWorkspace({ operatingMode: "internal", requestedWorkspace: "external" }).error, "workspace_not_enabled");
  assert.equal(resolveTicketWorkspace({ operatingMode: "service_provider", requestedWorkspace: "internal" }).error, "workspace_not_enabled");
});

test("hybrid organizations must explicitly select a workspace", () => {
  assert.equal(resolveTicketWorkspace({ operatingMode: "hybrid" }).error, "workspace_required");
  assert.deepEqual(resolveTicketWorkspace({ operatingMode: "hybrid", requestedWorkspace: "internal" }), { ok: true, workspace: "internal" });
  assert.deepEqual(resolveTicketWorkspace({ operatingMode: "hybrid", requestedWorkspace: "external" }), { ok: true, workspace: "external" });
});

test("unknown modes and workspace values fail closed", () => {
  assert.equal(resolveTicketWorkspace({ operatingMode: "unknown", requestedWorkspace: "internal" }).error, "unsupported_operating_mode");
  assert.equal(resolveTicketWorkspace({ operatingMode: "hybrid", requestedWorkspace: "other" }).error, "invalid_workspace");
});

test("public QR requests always resolve to external service", () => {
  assert.equal(resolvePublicRequestWorkspace(), "external");
});

test("legacy unclassified workspace is explicit and never inferred", () => {
  assert.equal(isLegacyUnclassifiedWorkspace(null), true);
  assert.equal(isLegacyUnclassifiedWorkspace(undefined), true);
  assert.equal(isLegacyUnclassifiedWorkspace("internal"), false);
  assert.equal(isLegacyUnclassifiedWorkspace("external"), false);
});

test("workspace scope requires explicit selection for hybrid reads and writes", () => {
  assert.deepEqual(
    resolveWorkspaceScope({ operatingMode: "hybrid", requestedWorkspace: "internal" }),
    { ok: true, workspace: "internal", requiresExplicitSelection: true }
  );
  assert.deepEqual(
    resolveWorkspaceScope({ operatingMode: "hybrid", requestedWorkspace: "external" }),
    { ok: true, workspace: "external", requiresExplicitSelection: true }
  );
  assert.equal(resolveWorkspaceScope({ operatingMode: "hybrid" }).error, "workspace_required");
});

test("workspace scope cannot be widened by a client-supplied disabled workspace", () => {
  assert.equal(
    resolveWorkspaceScope({ operatingMode: "internal", requestedWorkspace: "external" }).error,
    "workspace_not_enabled"
  );
  assert.equal(
    resolveWorkspaceScope({ operatingMode: "service_provider", requestedWorkspace: "internal" }).error,
    "workspace_not_enabled"
  );
  assert.deepEqual(
    resolveWorkspaceScope({ operatingMode: "internal" }),
    { ok: true, workspace: "internal", requiresExplicitSelection: false }
  );
});
