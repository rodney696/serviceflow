import pg from "pg";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { Pool } = pg;
export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.DB_POOL_SIZE || 10),
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: true } : undefined
});

export async function migrate() {
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(73190421)");
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const here = path.dirname(fileURLToPath(import.meta.url));
    const dir = path.resolve(here, "../migrations");
    const names = (await fs.readdir(dir)).filter(n => n.endsWith(".sql")).sort();
    for (const name of names) {
      const exists = await client.query("SELECT 1 FROM schema_migrations WHERE name=$1", [name]);
      if (exists.rowCount) continue;
      const sql = await fs.readFile(path.join(dir, name), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations(name) VALUES($1)", [name]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock(73190421)").catch(() => {});
    client.release();
  }
}

export async function query(text, params) {
  return pool.query(text, params);
}