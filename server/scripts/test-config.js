import assert from "node:assert/strict";
import { validateEnvironment } from "../src/config.js";

const base = {
  NODE_ENV: "production",
  DATABASE_URL: "postgres://serviceflow:password@db:5432/serviceflow",
  JWT_SECRET: "a".repeat(48),
  SETUP_TOKEN: "s".repeat(32),
  PORT: "3000",
  DB_POOL_SIZE: "10",
  CORS_ORIGIN: "https://app.example.com,https://admin.example.com"
};

const valid = validateEnvironment(base);
assert.equal(valid.port, 3000);
assert.deepEqual(valid.origins, ["https://app.example.com", "https://admin.example.com"]);
assert.equal(valid.vapidPublicKey,"");
const vapidPublicKey=Buffer.concat([Buffer.from([4]),Buffer.alloc(64,7)]).toString("base64url");
const vapidPrivateKey=Buffer.alloc(32,9).toString("base64url");
const configuredPush=validateEnvironment({...base,VAPID_PUBLIC_KEY:vapidPublicKey,VAPID_PRIVATE_KEY:vapidPrivateKey,VAPID_SUBJECT:"mailto:admin@example.com"});
assert.equal(configuredPush.vapidPublicKey,vapidPublicKey);
assert.throws(()=>validateEnvironment({...base,VAPID_PUBLIC_KEY:vapidPublicKey}),/VAPID/);
assert.throws(()=>validateEnvironment({...base,VAPID_PUBLIC_KEY:"invalid",VAPID_PRIVATE_KEY:vapidPrivateKey,VAPID_SUBJECT:"mailto:admin@example.com"}),/VAPID_PUBLIC_KEY/);
assert.throws(()=>validateEnvironment({...base,VAPID_PUBLIC_KEY:vapidPublicKey,VAPID_PRIVATE_KEY:vapidPrivateKey,VAPID_SUBJECT:"ftp://push.example.com"}),/VAPID_SUBJECT/);
assert.throws(() => validateEnvironment({ ...base, JWT_SECRET: "short" }), /JWT_SECRET/);
assert.throws(() => validateEnvironment({ ...base, SETUP_TOKEN: "short" }), /SETUP_TOKEN/);
assert.throws(() => validateEnvironment({ ...base, DATABASE_URL: "" }), /DATABASE_URL/);
assert.throws(() => validateEnvironment({ ...base, SETUP_TOKEN: "" }), /SETUP_TOKEN/);
assert.throws(() => validateEnvironment({ ...base, JWT_SECRET: "replace-with-at-least-32-random-characters" }), /JWT_SECRET/);
assert.throws(() => validateEnvironment({ ...base, JWT_SECRET: "change_me_but_this_value_is_long_enough_to_pass_length_checks" }), /JWT_SECRET/);
assert.throws(() => validateEnvironment({ ...base, SETUP_TOKEN: "your_secret_here_but_this_value_is_long_enough" }), /SETUP_TOKEN/);
assert.throws(() => validateEnvironment({ ...base, SETUP_TOKEN: "replace-with-at-least-24-random-characters" }), /SETUP_TOKEN/);
assert.throws(() => validateEnvironment({ ...base, DATABASE_URL: "postgres://serviceflow:replace-with-a-long-random-database-password@db:5432/serviceflow" }), /DATABASE_URL/);
assert.throws(() => validateEnvironment({ ...base, PORT: "70000" }), /PORT/);
assert.throws(() => validateEnvironment({ ...base, CORS_ORIGIN: "*" }), /CORS_ORIGIN/);
assert.throws(() => validateEnvironment({ ...base, CORS_ORIGIN: "http://app.example.com" }), /HTTPS/);
assert.throws(() => validateEnvironment({ ...base, CORS_ORIGIN: "https://app.example.com/path" }), /CORS_ORIGIN/);

const development = validateEnvironment({ ...base, NODE_ENV: "development", CORS_ORIGIN: "http://localhost:5173" });
assert.deepEqual(development.origins, ["http://localhost:5173"]);

const originalWarn = console.warn;
const warnings = [];
console.warn = message => warnings.push(String(message));
try {
  const localDevelopment = validateEnvironment({ NODE_ENV: "development" });
  assert.equal(localDevelopment.port, 3000);
  assert.ok(warnings.some(message => message.includes("DATABASE_URL")));
  assert.ok(warnings.some(message => message.includes("JWT_SECRET")));
  assert.throws(() => validateEnvironment({ NODE_ENV: "development", STRICT_ENV: "true" }), /DATABASE_URL/);
} finally {
  console.warn = originalWarn;
}
assert.throws(() => validateEnvironment({ ...base, DATABASE_URL: "postgres://", NODE_ENV: "production" }), /DATABASE_URL/);

const originalError = console.error;
const errors = [];
console.error = message => errors.push(String(message));
try {
  const sameOriginOnly = validateEnvironment({ ...base, CORS_ORIGIN: "" });
  assert.deepEqual(sameOriginOnly.origins, []);
  assert.ok(errors.some(message => message.includes("CORS_ORIGIN")));
} finally {
  console.error = originalError;
}

console.log("Environment configuration tests passed.");
