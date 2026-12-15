import test from "node:test";
import assert from "node:assert/strict";
import { createRequireAuth, requirePermission } from "../src/auth.js";

function responseRecorder() {
  return {
    statusCode: null,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    }
  };
}

test("invalid JWT is rejected without querying the database", async () => {
  let queried = false;
  const middleware = createRequireAuth({
    verifyToken() { throw new Error("invalid token"); },
    lookupUser() { queried = true; }
  });
  const res = responseRecorder();

  await middleware({ headers: { authorization: "Bearer invalid" } }, res, () => {
    assert.fail("next must not be called");
  });

  assert.equal(res.statusCode, 401);
  assert.equal(res.payload.error, "Недействительная или просроченная сессия");
  assert.equal(queried, false);
});

test("database errors propagate instead of being returned as HTTP 401", async () => {
  const databaseError = new Error("database connection lost");
  const middleware = createRequireAuth({
    verifyToken: () => ({ sub: "user-1", org: "org-1", iat: 1 }),
    lookupUser: async () => { throw databaseError; }
  });
  const res = responseRecorder();

  await assert.rejects(
    middleware({ headers: { authorization: "Bearer valid" } }, res, () => {
      assert.fail("next must not be called");
    }),
    error => error === databaseError
  );
  assert.equal(res.statusCode, null);
});

test("valid session loads the user and continues", async () => {
  const user = { id: "user-1", organization_id: "org-1", role: "employee" };
  let nextCalled = false;
  const middleware = createRequireAuth({
    verifyToken: () => ({ sub: "user-1", org: "org-1", iat: 1 }),
    lookupUser: async () => ({ rowCount: 1, rows: [user] })
  });
  const req = { headers: { authorization: "Bearer valid" } };
  const res = responseRecorder();

  await middleware(req, res, () => { nextCalled = true; });

  assert.equal(req.user, user);
  assert.equal(nextCalled, true);
  assert.equal(res.statusCode, null);
});


test("missing bearer token is rejected without querying the database", async () => {
  let queried = false;
  const middleware = createRequireAuth({
    lookupUser() { queried = true; }
  });
  const res = responseRecorder();

  await middleware({ headers: {} }, res, () => {
    assert.fail("next must not be called");
  });

  assert.equal(res.statusCode, 401);
  assert.equal(res.payload.error, "Требуется авторизация");
  assert.equal(queried, false);
});

test("inactive or removed membership is rejected", async () => {
  const middleware = createRequireAuth({
    verifyToken: () => ({ sub: "user-1", org: "org-1", iat: 1 }),
    lookupUser: async () => ({ rowCount: 0, rows: [] })
  });
  const res = responseRecorder();

  await middleware({ headers: { authorization: "Bearer valid" } }, res, () => {
    assert.fail("next must not be called");
  });

  assert.equal(res.statusCode, 401);
  assert.equal(res.payload.error, "Учётная запись недоступна");
});

test("a token issued before the latest password change is rejected", async () => {
  const middleware = createRequireAuth({
    verifyToken: () => ({ sub: "user-1", org: "org-1", iat: 1 }),
    lookupUser: async () => ({
      rowCount: 1,
      rows: [{ id: "user-1", password_changed_at: new Date() }]
    })
  });
  const res = responseRecorder();

  await middleware({ headers: { authorization: "Bearer valid" } }, res, () => {
    assert.fail("next must not be called");
  });

  assert.equal(res.statusCode, 401);
  assert.equal(res.payload.error, "Пароль изменён. Войдите с новым паролем.");
});


test("revoked membership session versions reject previously issued tokens", async () => {
  const middleware = createRequireAuth({
    verifyToken: () => ({ sub: "user-1", org: "org-1", iat: 1, sv: 0 }),
    lookupUser: async () => ({
      rowCount: 1,
      rows: [{ id: "user-1", session_version: 1 }]
    })
  });
  const res = responseRecorder();
  let nextCalled = false;

  await middleware({ headers: { authorization: "Bearer old-session" } }, res, () => {
    nextCalled = true;
  });

  assert.equal(res.statusCode, 401);
  assert.equal(res.payload.error, "Сессия отозвана. Войдите снова.");
  assert.equal(nextCalled, false);
});

test("permission middleware denies missing permissions and allows explicit grants", () => {
  const middleware = requirePermission("tickets.assign");
  const denied = responseRecorder();
  let deniedNext = false;

  middleware({ user: { role: "employee", permissions: {} } }, denied, () => {
    deniedNext = true;
  });
  assert.equal(denied.statusCode, 403);
  assert.equal(deniedNext, false);

  const allowed = responseRecorder();
  let allowedNext = false;
  middleware({ user: { role: "employee", permissions: { "tickets.assign": true } } }, allowed, () => {
    allowedNext = true;
  });
  assert.equal(allowedNext, true);
  assert.equal(allowed.statusCode, null);
});
