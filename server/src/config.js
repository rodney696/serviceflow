import { z } from "zod";

function isTemplateSecret(value) {
  return typeof value === "string" && /^(?:replace-with-|change[_-]?me(?:$|[-_])|your[_-]?secret[_-]?here(?:$|[-_]))/i.test(value.trim());
}

const requiredSecretsSchema = z.object({
  DATABASE_URL: z.string().trim().min(1, "обязательная переменная не задана").refine(value => {
    try {
      const parsed = new URL(value);
      return ["postgres:", "postgresql:"].includes(parsed.protocol) && Boolean(parsed.hostname) && parsed.pathname.length > 1 && !isTemplateSecret(decodeURIComponent(parsed.password || ""));
    } catch {
      return false;
    }
  }, "должен быть корректным URL PostgreSQL"),
  JWT_SECRET: z.string().trim().min(32, "должен содержать не менее 32 символов").refine(value => !isTemplateSecret(value), "не должен содержать шаблонное значение"),
  SETUP_TOKEN: z.string().trim().min(24, "должен содержать не менее 24 символов").refine(value => !isTemplateSecret(value), "не должен содержать шаблонное значение")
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

  const vapidPublicKey=(env.VAPID_PUBLIC_KEY||"").trim();
  const vapidPrivateKey=(env.VAPID_PRIVATE_KEY||"").trim();
  const vapidSubject=(env.VAPID_SUBJECT||"").trim();
  const pushConfigured=Boolean(vapidPublicKey||vapidPrivateKey||vapidSubject);
  if(pushConfigured){
    if(!vapidPublicKey||!vapidPrivateKey||!vapidSubject){
      errors.push("VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY и VAPID_SUBJECT должны быть заданы вместе");
    }else{
      try{
        const publicBytes=Buffer.from(vapidPublicKey,"base64url");
        const privateBytes=Buffer.from(vapidPrivateKey,"base64url");
        if(publicBytes.length!==65||publicBytes[0]!==4)errors.push("VAPID_PUBLIC_KEY: ожидается публичный ключ P-256 в base64url");
        if(privateBytes.length!==32)errors.push("VAPID_PRIVATE_KEY: ожидается приватный ключ P-256 в base64url");
        let validSubject=false;
        if(/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/.test(vapidSubject))validSubject=true;
        else{
          try{
            const subjectUrl=new URL(vapidSubject);
            validSubject=subjectUrl.protocol==="https:"&&Boolean(subjectUrl.hostname)&&!subjectUrl.username&&!subjectUrl.password;
          }catch{}
        }
        if(!validSubject)errors.push("VAPID_SUBJECT: укажите корректный mailto: адрес или HTTPS URL");
      }catch{
        errors.push("VAPID: некорректный формат ключей");
      }
    }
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

  return { port, poolSize, origins, vapidPublicKey: pushConfigured && !errors.length ? vapidPublicKey : "" };
}
