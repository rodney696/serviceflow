import assert from "node:assert/strict";
import { validateEnvironment } from "../src/config.js";

const base = {
  NODE_ENV: "production",
  DATABASE_URL: "postgres://serviceflow:password@db:5432/serviceflow",
  JWT_SECRET: "a".repeat(48),
  SETUP_TOKEN: "b".repeat(32),
  PORT: "3000",
  DB_POOL_SIZE: "10",
  CORS_ORIGIN: "https://app.example.com,https://admin.example.com"
};

const valid = validateEnvironment(base);
assert.equal(valid.port, 3000);
assert.deepEqual(valid.origins, ["https://app.example.com", "https://admin.example.com"]);
assert.throws(() => validateEnvironment({ ...base, JWT_SECRET: "short" }), /JWT_SECRET/);
assert.throws(() => validateEnvironment({ ...base, DATABASE_URL: "" }), /DATABASE_URL/);
assert.throws(() => validateEnvironment({ ...base, SETUP_TOKEN: "short" }), /SETUP_TOKEN/);
assert.throws(() => validateEnvironment({ ...base, PORT: "70000" }), /PORT/);
assert.throws(() => validateEnvironment({ ...base, CORS_ORIGIN: "*" }), /CORS_ORIGIN/);
assert.throws(() => validateEnvironment({ ...base, CORS_ORIGIN: "http://app.example.com" }), /HTTPS/);
assert.throws(() => validateEnvironment({ ...base, CORS_ORIGIN: "https://app.example.com/path" }), /CORS_ORIGIN/);

const development = validateEnvironment({ ...base, NODE_ENV: "development", CORS_ORIGIN: "http://localhost:5173" });
assert.deepEqual(development.origins, ["http://localhost:5173"]);
console.log("Environment configuration tests passed.");
