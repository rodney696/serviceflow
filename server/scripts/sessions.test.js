import test from "node:test";
import assert from "node:assert/strict";
import {createRefreshToken,hashRefreshToken,readRefreshCookie} from "../src/sessions.js";

test("refresh tokens are cryptographically random and URL-safe",()=>{
  const first=createRefreshToken(),second=createRefreshToken();
  assert.match(first,/^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(first,second);
});

test("refresh tokens are stored as one-way SHA-256 hashes",()=>{
  const token=createRefreshToken(),hash=hashRefreshToken(token);
  assert.match(hash,/^[a-f0-9]{64}$/);
  assert.notEqual(hash,token);
  assert.equal(hashRefreshToken(token),hash);
});

test("refresh cookie parser handles multiple cookies and encoded values",()=>{
  assert.equal(readRefreshCookie({headers:{cookie:"theme=dark; sf_refresh=abc%2F123; locale=ru"}}),"abc/123");
  assert.equal(readRefreshCookie({headers:{cookie:"theme=dark"}}),"");
  assert.equal(readRefreshCookie({headers:{}}),"");
});

test("expired refresh-session cleanup deletes in bounded batches",async()=>{
  let statement="";
  const count=await (await import("../src/sessions.js")).cleanupExpiredRefreshSessions(async(sql)=>{
    statement=sql;
    return {rowCount:3,rows:[{id:"one"},{id:"two"},{id:"three"}]};
  });
  assert.equal(count,3);
  assert.match(statement,/expires_at<=now\(\)/);
  assert.match(statement,/ORDER BY expires_at\s+LIMIT 500/);
  assert.match(statement,/DELETE FROM refresh_sessions/);
});
