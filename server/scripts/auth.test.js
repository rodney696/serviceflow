import test from "node:test";
import assert from "node:assert/strict";
import { createRequireAuth } from "../src/auth.js";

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
