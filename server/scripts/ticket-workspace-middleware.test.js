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
