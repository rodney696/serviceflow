const REQUIRED_SECRETS = [
  ["DATABASE_URL", value => /^postgres(?:ql)?:\\/\\//i.test(value), "должен быть URL PostgreSQL"],
  ["JWT_SECRET", value => value.length >= 32, "должен содержать не менее 32 символов"],
  ["SETUP_TOKEN", value => value.length >= 24, "должен содержать не менее 24 символов"]
];

export function validateEnvironment(env = process.env) {
  const errors = [];
  for (const [name, validate, hint] of REQUIRED_SECRETS) {
    const value = env[name]?.trim();
    if (!value) errors.push(`${name}: обязательная переменная не задана`);
    else if (!validate(value)) errors.push(`${name}: ${hint}`);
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
    console.warn("[config] CORS_ORIGIN не задан: междоменные запросы запрещены; same-origin API остаётся доступен.");
  }

  if (errors.length) {
    throw new Error("Некорректная конфигурация ServiceFlow:\\n- " + errors.join("\\n- "));
  }

  return { port, origins };
}
