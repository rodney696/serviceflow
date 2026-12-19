import { resolveWorkspaceScope } from "./ticket-workspaces.js";

/**
 * Resolve an authenticated request to exactly one enabled ticket workspace.
 * The workspace is selected through X-ServiceFlow-Workspace so the same
 * contract works for list, detail, comments, reports and collaboration routes.
 * Never infer a hybrid workspace from an object/customer relationship.
 */
export function createTicketWorkspaceMiddleware({ query }) {
  if (typeof query !== "function") throw new TypeError("query must be a function");

  return async function requireTicketWorkspace(req, res, next) {
    const headerWorkspace = req.get?.("X-ServiceFlow-Workspace") ?? req.headers?.["x-serviceflow-workspace"];
    const queryWorkspace = req.query?.workspace;
    if (headerWorkspace && queryWorkspace && headerWorkspace !== queryWorkspace) {
      return res.status(400).json({ error: "workspace_selection_conflict" });
    }

    const requestedWorkspace = headerWorkspace || queryWorkspace || undefined;
    const settings = await query(
      "SELECT operating_mode FROM organization_settings WHERE organization_id=$1",
      [req.user.organization_id]
    );
    if (!settings.rowCount) {
      return res.status(409).json({ error: "organization_settings_missing" });
    }

    const scope = resolveWorkspaceScope({
      operatingMode: settings.rows[0].operating_mode,
      requestedWorkspace
    });
    if (!scope.ok) {
      const status = scope.error === "workspace_not_enabled" ? 403
        : scope.error === "unsupported_operating_mode" ? 409 : 400;
      return res.status(status).json({ error: scope.error });
    }

    const ticketId = req.params?.id;
    const scopedPath = /(?:^|\\/)tickets\\/[^/]+(?:\\/|$)/.test(req.path || "");
    if (ticketId && scopedPath) {
      const ticket = await query(
        "SELECT id FROM tickets WHERE id=$1 AND organization_id=$2 AND workspace=$3",
        [ticketId, req.user.organization_id, scope.workspace]
      );
      if (!ticket.rowCount) {
        return res.status(404).json({ error: "Заявка не найдена" });
      }
    }

    const queriedTicketId = req.query?.ticketId;
    if (queriedTicketId && (req.path || "").includes("/team/transfer-targets")) {
      const ticket = await query(
        "SELECT id FROM tickets WHERE id=$1 AND organization_id=$2 AND workspace=$3",
        [queriedTicketId, req.user.organization_id, scope.workspace]
      );
      if (!ticket.rowCount) {
        return res.status(404).json({ error: "Заявка не найдена" });
      }
    }

    const procurementId = req.params?.id;
    const procurementPath = /(?:^|\\/)procurement\\/[^/]+(?:\\/|$)/.test(req.path || "");
    if (procurementId && procurementPath) {
      const request = await query(
        `SELECT p.id FROM procurement_requests p
         LEFT JOIN tickets t ON t.id=p.ticket_id AND t.organization_id=p.organization_id
         WHERE p.id=$1 AND p.organization_id=$2
           AND (p.ticket_id IS NULL OR t.workspace=$3)`,
        [procurementId, req.user.organization_id, scope.workspace]
      );
      if (!request.rowCount) {
        return res.status(404).json({ error: "Запрос на оборудование не найден" });
      }
    }

    req.ticketWorkspace = scope.workspace;
    return next();
  };
}
