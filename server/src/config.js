import { z } from "zod";

const requiredSecretsSchema = z.object({
  DATABASE_URL: z.string().trim().min(1, "обязательная переменная не задана").refine(value => {
    try {
      const parsed = new URL(value);
      return ["postgres:", "postgresql:"].includes(parsed.protocol) && Boolean(parsed.hostname) && parsed.pathname.length > 1;
    } catch {
      return false;
    }
  }, "должен быть корректным URL PostgreSQL"),
  JWT_SECRET: z.string().trim().min(32, "должен содержать не менее 32 символов"),
  SETUP_TOKEN: z.string().trim().min(24, "должен содержать не менее 24 символов")
});

export function validateEnvironment(env = process.env) {
  const errors = [];
  const warnings = [];
  const strict = env.NODE_ENV === "production" || env.STRICT_ENV === "true";
  const required = requiredSecretsSchema.safeParse({
    DATABASE_URL: env.DATABASE_URL,
    JWT_SECRET: env.JWT_SECRET,
    SETUP_TOKEN: env.SETUP_TOKEN
  });
  if (!required.success) {
    for (const issue of required.error.issues) {
      const name = String(issue.path[0] || "environment");
      (strict ? errors : warnings).push(`${name}: ${issue.message}`);
    }
  }

  const port = env.PORT === undefined || env.PORT === "" ? 3000 : Number(env.PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    errors.push("PORT: должно быть целым числом от 1 до 65535");
  }

  const poolSize = env.DB_POOL_SIZE === undefined || env.DB_POOL_SIZE === "" ? 10 : Number(env.DB_POOL_SIZE);
  if (!Number.isInteger(poolSize) || poolSize < 1 || poolSize > 100) {
    errors.push("DB_POOL_SIZE: должно быть целым числом от 1 до 100");
  }

  const origins = [];
  const rawOrigins = env.CORS_ORIGIN?.trim() || "";
  if (rawOrigins) {
    for (const item of rawOrigins.split(",")) {
      const origin = item.trim();
      if (!origin || origin === "*") {
        errors.push("CORS_ORIGIN: wildcard и пустые элементы списка запрещены");
        continue;
      }
      try {
        const parsed = new URL(origin);
        if (!["http:", "https:"].includes(parsed.protocol) ||
            parsed.origin !== origin || parsed.username || parsed.password ||
            parsed.pathname !== "/" || parsed.search || parsed.hash) {
          errors.push(`CORS_ORIGIN: укажите только origin без пути: ${origin}`);
          continue;
        }
        if (env.NODE_ENV === "production" && parsed.protocol !== "https:") {
          errors.push(`CORS_ORIGIN: в production разрешён только HTTPS: ${origin}`);
          continue;
        }
        if (!origins.includes(parsed.origin)) origins.push(parsed.origin);
      } catch {
        errors.push(`CORS_ORIGIN: некорректный адрес: ${origin}`);
      }
    }
  } else if (env.NODE_ENV === "production") {
    console.error("[config] CORS_ORIGIN не задан: междоменные запросы запрещены; same-origin API остаётся доступен. Если нужен отдельный frontend-домен, задайте список HTTPS-origin в .env.");
  }

  if (warnings.length) {
    console.warn("[config] Некорректная или неполная конфигурация разработки:\\n- " + warnings.join("\\n- "));
  }
  if (errors.length) {
    throw new Error("Некорректная конфигурация ServiceFlow:\\n- " + errors.join("\\n- "));
  }

  return { port, poolSize, origins };
}
