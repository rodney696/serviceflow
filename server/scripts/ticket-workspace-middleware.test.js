import test from "node:test";
import assert from "node:assert/strict";
import { createTicketWorkspaceMiddleware } from "../src/ticket-workspace-middleware.js";

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; }
  };
}

function request({ mode = "hybrid", header, query } = {}) {
  const calls = [];
  const middleware = createTicketWorkspaceMiddleware({
    query: async (sql, params) => {
      calls.push({ sql, params });
      return { rowCount: mode ? 1 : 0, rows: mode ? [{ operating_mode: mode }] : [] };
    }
  });
  const req = {
    user: { organization_id: "org-1" },
    headers: header ? { "x-serviceflow-workspace": header } : {},
    query: query ? { workspace: query } : {},
    get(name) { return this.headers[name.toLowerCase()]; }
  };
  return { middleware, req, res: response(), calls };
}

test("hybrid request scope requires an explicit header selection", async () => {
  const ctx = request();
  let nextCalled = false;
  await ctx.middleware(ctx.req, ctx.res, () => { nextCalled = true; });
  assert.equal(ctx.res.statusCode, 400);
  assert.deepEqual(ctx.res.body, { error: "workspace_required" });
  assert.equal(nextCalled, false);
});

test("hybrid request scope stores the selected workspace on the request", async () => {
  const ctx = request({ header: "internal" });
  let nextCalled = false;
  await ctx.middleware(ctx.req, ctx.res, () => { nextCalled = true; });
  assert.equal(ctx.req.ticketWorkspace, "internal");
  assert.equal(ctx.res.statusCode, 200);
  assert.equal(nextCalled, true);
});

test("single-workspace mode rejects a request for the disabled workspace", async () => {
  const ctx = request({ mode: "service_provider", header: "internal" });
  await ctx.middleware(ctx.req, ctx.res, () => assert.fail("next must not be called"));
  assert.equal(ctx.res.statusCode, 403);
  assert.deepEqual(ctx.res.body, { error: "workspace_not_enabled" });
});

test("header and query selections cannot conflict", async () => {
  const ctx = request({ header: "internal", query: "external" });
  await ctx.middleware(ctx.req, ctx.res, () => assert.fail("next must not be called"));
  assert.equal(ctx.res.statusCode, 400);
  assert.deepEqual(ctx.res.body, { error: "workspace_selection_conflict" });
  assert.equal(ctx.calls.length, 0);
});

test("missing organization settings fail closed", async () => {
  const ctx = request({ mode: null, header: "external" });
  await ctx.middleware(ctx.req, ctx.res, () => assert.fail("next must not be called"));
  assert.equal(ctx.res.statusCode, 409);
  assert.deepEqual(ctx.res.body, { error: "organization_settings_missing" });
});

test("ticket detail requests cannot cross the selected workspace", async () => {
  const calls = [];
  const middleware = createTicketWorkspaceMiddleware({
    query: async (sql, params) => {
      calls.push({ sql, params });
      if (sql.includes("organization_settings")) return { rowCount: 1, rows: [{ operating_mode: "hybrid" }] };
      return { rowCount: 0, rows: [] };
    }
  });
  const req = {
    user: { organization_id: "org-1" },
    headers: { "x-serviceflow-workspace": "internal" },
    params: { id: "ticket-external" },
    path: "/tickets/ticket-external/comments",
    query: {},
    get(name) { return this.headers[name.toLowerCase()]; }
  };
  const res = response();
  await middleware(req, res, () => assert.fail("next must not be called for a ticket in another workspace"));
  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.body, { error: "Заявка не найдена" });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].params, ["ticket-external", "org-1", "internal"]);
});

test("ticket detail requests continue only when the ticket belongs to the selected workspace", async () => {
  const middleware = createTicketWorkspaceMiddleware({
    query: async (sql) => sql.includes("organization_settings")
      ? { rowCount: 1, rows: [{ operating_mode: "hybrid" }] }
      : { rowCount: 1, rows: [{ id: "ticket-internal" }] }
  });
  const req = {
    user: { organization_id: "org-1" },
    headers: { "x-serviceflow-workspace": "internal" },
    params: { id: "ticket-internal" },
    path: "/tickets/ticket-internal/history",
    query: {},
    get(name) { return this.headers[name.toLowerCase()]; }
  };
  const res = response();
  let nextCalled = false;
  await middleware(req, res, () => { nextCalled = true; });
  assert.equal(req.ticketWorkspace, "internal");
  assert.equal(nextCalled, true);
});

test("procurement records linked to another workspace are not accessible", async () => {
  const calls = [];
  const middleware = createTicketWorkspaceMiddleware({
    query: async (sql, params) => {
      calls.push({ sql, params });
      if (sql.includes("organization_settings")) return { rowCount: 1, rows: [{ operating_mode: "hybrid" }] };
      return { rowCount: 0, rows: [] };
    }
  });
  const req = {
    user: { organization_id: "org-1" },
    headers: { "x-serviceflow-workspace": "external" },
    params: { id: "purchase-1" },
    path: "/api/procurement/purchase-1/confirm-received",
    query: {},
    get(name) { return this.headers[name.toLowerCase()]; }
  };
  const res = response();
  await middleware(req, res, () => assert.fail("next must not be called for procurement linked to another workspace"));
  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.body, { error: "Запрос на оборудование не найден" });
  assert.match(calls[1].sql, /LEFT JOIN tickets/);
  assert.deepEqual(calls[1].params, ["purchase-1", "org-1", "external"]);
});
