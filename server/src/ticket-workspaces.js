const WORKSPACES = Object.freeze(["internal", "external"]);
const OPERATING_MODES = Object.freeze(["internal", "service_provider", "hybrid"]);

/**
 * Resolve the workspace for a new staff-created ticket.
 *
 * Single-workspace organizations can omit the field. Hybrid organizations
 * must choose explicitly; silently inferring from an object/customer is unsafe.
 */
export function resolveTicketWorkspace({ operatingMode, requestedWorkspace } = {}) {
  if (!OPERATING_MODES.includes(operatingMode)) {
    return { ok: false, error: "unsupported_operating_mode" };
  }

  if (requestedWorkspace !== undefined && requestedWorkspace !== null && !WORKSPACES.includes(requestedWorkspace)) {
    return { ok: false, error: "invalid_workspace" };
  }

  if (operatingMode === "internal") {
    if (requestedWorkspace && requestedWorkspace !== "internal") {
      return { ok: false, error: "workspace_not_enabled" };
    }
    return { ok: true, workspace: "internal" };
  }

  if (operatingMode === "service_provider") {
    if (requestedWorkspace && requestedWorkspace !== "external") {
      return { ok: false, error: "workspace_not_enabled" };
    }
    return { ok: true, workspace: "external" };
  }

  if (!requestedWorkspace) {
    return { ok: false, error: "workspace_required" };
  }

  return { ok: true, workspace: requestedWorkspace };
}

/**
 * Resolve the mandatory scope for ticket reads and writes.
 * Hybrid organizations must supply an explicit workspace on every scoped
 * request. Single-workspace organizations cannot use a query parameter to
 * reach the disabled workspace.
 */
export function resolveWorkspaceScope({ operatingMode, requestedWorkspace } = {}) {
  const resolved = resolveTicketWorkspace({ operatingMode, requestedWorkspace });
  if (!resolved.ok) return resolved;
  return { ...resolved, requiresExplicitSelection: operatingMode === "hybrid" };
}

/** Public QR intake is always part of external service. */
export function resolvePublicRequestWorkspace() {
  return "external";
}

/**
 * Legacy hybrid tickets are deliberately left unclassified by migration.
 * Callers must not guess their workspace from object/customer relationships.
 */
export function isLegacyUnclassifiedWorkspace(value) {
  return value === null || value === undefined;
}


/**
 * Do not let an organization disable a workspace while it still contains
 * tickets: doing so would make operational records disappear from normal views.
 * Legacy NULL tickets must be explicitly classified before leaving hybrid mode.
 */
export function resolveOperatingModeChange({
  requestedMode,
  internalCount = 0,
  externalCount = 0,
  unclassifiedCount = 0
} = {}) {
  if (!OPERATING_MODES.includes(requestedMode)) {
    return { ok: false, error: "unsupported_operating_mode" };
  }
  if (requestedMode === "hybrid") {
    return { ok: true, operatingMode: "hybrid" };
  }

  const hiddenCount = requestedMode === "internal"
    ? Number(externalCount) + Number(unclassifiedCount)
    : Number(internalCount) + Number(unclassifiedCount);
  if (hiddenCount > 0) {
    return { ok: false, error: "workspace_data_would_be_hidden", hiddenCount };
  }
  return { ok: true, operatingMode: requestedMode };
}
