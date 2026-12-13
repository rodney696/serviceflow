import "dotenv/config";
import express from "express";
import helmet from "helmet";
import cors from "cors";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { pool, query, migrate } from "./db.js";
import { requireAuth, requirePermission, signToken } from "./auth.js";

const app = express();
app.disable("x-powered-by");
app.use(helmet());
app.use(cors({ origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(",") : false }));
app.use(express.json({ limit: "256kb" }));

app.get("/api/health", async (_req, res) => {
  try { await query("SELECT 1"); res.json({ status: "ok", service: "serviceflow-api" }); }
  catch { res.status(503).json({ status: "unavailable" }); }
});

app.post("/api/setup/initialize", async (req, res) => {
  const schema = z.object({
    setupToken: z.string().min(24),
    organizationName: z.string().trim().min(2).max(120),
    organizationSlug: z.string().trim().min(2).max(48).regex(/^[a-z0-9-]+$/),
    fullName: z.string().trim().min(2).max(120),
    email: z.string().email().max(254).transform(v => v.toLowerCase()),
    password: z.string().min(12).max(200)
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Проверьте поля первого запуска" });
  if (!process.env.SETUP_TOKEN || req.body.setupToken !== process.env.SETUP_TOKEN) {
    return res.status(403).json({ error: "Неверный токен первоначальной настройки" });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(73190422)");
    const count = await client.query("SELECT count(*)::int AS n FROM users");
    if (count.rows[0].n > 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Первоначальная настройка уже выполнена" });
    }
    const v = parsed.data;
    const org = await client.query(
      "INSERT INTO organizations(name,slug) VALUES($1,$2) RETURNING id",
      [v.organizationName, v.organizationSlug]
    );
    const hash = await bcrypt.hash(v.password, 12);
    const user = await client.query(
      "INSERT INTO users(email,full_name,password_hash) VALUES($1,$2,$3) RETURNING id,email,full_name",
      [v.email, v.fullName, hash]
    );
    const membership = await client.query(
      "INSERT INTO memberships(organization_id,user_id,role,permissions) VALUES($1,$2,'admin','{}') RETURNING organization_id,role",
      [org.rows[0].id, user.rows[0].id]
    );
    await client.query("COMMIT");
    res.status(201).json({ user: user.rows[0], organization: { id: org.rows[0].id, name: v.organizationName }, token: signToken(user.rows[0], membership.rows[0]) });
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.code === "23505") return res.status(409).json({ error: "Организация или пользователь уже существуют" });
    console.error("setup failed", error.message);
    res.status(500).json({ error: "Не удалось выполнить первоначальную настройку" });
  } finally { client.release(); }
});

app.post("/api/auth/login", async (req, res) => {
  const parsed = z.object({ organizationSlug: z.string().min(2).max(48), email: z.string().email().transform(v => v.toLowerCase()), password: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Укажите корректные логин и пароль" });
  const result = await query(
    `SELECT u.id,u.email,u.full_name,u.password_hash,m.organization_id,m.role
     FROM users u JOIN memberships m ON m.user_id=u.id
     JOIN organizations o ON o.id=m.organization_id\n     WHERE u.email=$1 AND o.slug=$2 AND u.is_active=true LIMIT 1`,
    [parsed.data.email, parsed.data.organizationSlug]
  );
  const user = result.rows[0];
  if (!user || !(await bcrypt.compare(parsed.data.password, user.password_hash))) {
    return res.status(401).json({ error: "Неверный логин или пароль" });
  }
  res.json({ token: signToken(user, user), user: { id:user.id,email:user.email,fullName:user.full_name,role:user.role } });
});

app.get("/api/auth/me", requireAuth, (req,res) => {
  const u=req.user;
  res.json({ id:u.id,email:u.email,fullName:u.full_name,role:u.role,organizationId:u.organization_id,permissions:u.permissions });
});

app.get("/api/tickets", requireAuth, requirePermission("tickets.view"), async (req,res) => {
  const result=await query(
    `SELECT t.id,t.number,t.title,t.description,t.status,t.priority,t.planned_at,t.deadline_at,t.created_at,
      o.name AS object_name,u.full_name AS assignee_name
     FROM tickets t LEFT JOIN objects o ON o.id=t.object_id AND o.organization_id=t.organization_id
     LEFT JOIN users u ON u.id=t.assignee_id
     WHERE t.organization_id=$1 ORDER BY t.created_at DESC LIMIT 200`,
    [req.user.organization_id]
  );
  res.json({items:result.rows});
});

app.post("/api/tickets", requireAuth, requirePermission("tickets.create"), async (req,res) => {
  const parsed=z.object({
    title:z.string().trim().min(2).max(180),
    description:z.string().max(10000).optional(),
    objectId:z.string().uuid().optional().nullable(),
    priority:z.enum(["low","normal","high","critical"]).optional(),
    plannedAt:z.string().datetime().optional().nullable(),
    deadlineAt:z.string().datetime().optional().nullable()
  }).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Проверьте данные заявки"});
  const v=parsed.data;
  if(v.objectId){
    const object=await query("SELECT id FROM objects WHERE id=$1 AND organization_id=$2",[v.objectId,req.user.organization_id]);
    if(!object.rowCount) return res.status(400).json({error:"Объект не найден в вашей организации"});
  }
  const result=await query(
    `INSERT INTO tickets(organization_id,object_id,title,description,priority,planned_at,deadline_at,created_by)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8)
     RETURNING id,number,title,description,status,priority,planned_at,deadline_at,created_at`,
    [req.user.organization_id,v.objectId||null,v.title,v.description||"",v.priority||"normal",v.plannedAt||null,v.deadlineAt||null,req.user.id]
  );
  await query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id) VALUES($1,$2,'ticket.created','ticket',$3)",
    [req.user.organization_id,req.user.id,result.rows[0].id]);
  res.status(201).json(result.rows[0]);
});

app.use((err,_req,res,_next)=>{ console.error("api error",err.message); res.status(500).json({error:"Внутренняя ошибка сервера"}); });
const port=Number(process.env.PORT||3000);
await migrate();
app.listen(port,"0.0.0.0",()=>console.log(`ServiceFlow API listening on ${port}`));
process.on("SIGTERM",async()=>{await pool.end();process.exit(0);});