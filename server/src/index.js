import "dotenv/config";
import "express-async-errors";
import express from "express";
import multer from "multer";
import path from "node:path";
import fs from "node:fs/promises";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import cors from "cors";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { pool, query, migrate } from "./db.js";
import { requireAuth, requirePermission } from "./auth.js";
import { issueSession, rotateRefreshSession, revokeRefreshSession, clearRefreshCookie, readRefreshCookie } from "./sessions.js";
import { validateEnvironment } from "./config.js";
import { formatLocalDateInput, isValidDateInput } from "./date-utils.js";
import ticketCollaborationRouter from "./ticket-collaboration.js";
import ticketTeamsRouter from "./ticket-teams.js";
import serviceCatalogRouter from "./service-catalog.js";
import organizationFoldersRouter from "./organization-folders.js";
import contractRouter, { startRetentionWorker, stopRetentionWorker } from "./contracts.js";
import { startPushDeliveryWorker, stopPushDeliveryWorker } from "./push-delivery.js";
import { startTicketScheduleReminderWorker, stopTicketScheduleReminderWorker } from "./ticket-schedule-reminders.js";
import { resolveDocumentStoragePath } from "./storage-paths.js";
import { createTicketWorkspaceMiddleware } from "./ticket-workspace-middleware.js";
import { resolveOperatingModeChange, resolveWorkspaceScope } from "./ticket-workspaces.js";

const runtimeConfig = validateEnvironment();
const requireTicketWorkspace = createTicketWorkspaceMiddleware({ query });

const defaultRolePermissions = {
  employee: {"tickets.view":true,"tickets.view_all":false,"tickets.report_any":false,"objects.view":true,"objects.comment":true,"documents.view":true,"documents.upload":true,"tickets.comment":true,"tickets.claim":true,"tickets.transfer":true,"procurement.view":true,"procurement.view_all":false,"procurement.create":true,"maintenance.view":true,"maintenance.complete":true},
  dispatcher: {"tickets.view":true,"tickets.view_all":true,"tickets.report_any":true,"tickets.create":true,"tickets.edit":true,"tickets.assign":true,"tickets.transfer":true,"tickets.comment":true,"objects.view":true,"objects.comment":true,"documents.view":true,"objects.create":true,"users.view":true,"procurement.view":true,"procurement.view_all":true,"procurement.review":true,"procurement.receive":true,"maintenance.view":true,"maintenance.manage":true,"maintenance.complete":true},
  manager: {"tickets.view":true,"tickets.view_all":true,"tickets.report_any":true,"tickets.create":true,"tickets.edit":true,"tickets.assign":true,"tickets.transfer":true,"tickets.comment":true,"team.availability.manage":true,"objects.view":true,"objects.comment":true,"documents.view":true,"documents.upload":true,"objects.create":true,"users.view":true,"users.invite":true,"procurement.view":true,"procurement.view_all":true,"procurement.review":true,"procurement.receive":true,"maintenance.view":true,"maintenance.manage":true,"maintenance.complete":true,"contracts.view":true,"contracts.manage":true,"retention.view":true,"retention.manage":true,"trash.view":true,"trash.restore":true}
};
const allowedPermissionKeys = new Set([
  "tickets.view","tickets.view_all","tickets.report_any","tickets.create","tickets.edit","tickets.assign","tickets.comment","tickets.claim","tickets.transfer","team.availability.manage","team.teams.manage",
  "objects.view","objects.create","objects.edit","customers.edit","objects.comment","documents.view","documents.upload","documents.delete",
  "users.view","users.invite","users.manage","users.manage_permissions","settings.manage",
  "procurement.view","procurement.view_all","procurement.create","procurement.review","procurement.receive",
  "maintenance.view","maintenance.manage","maintenance.complete",
  "contracts.view","contracts.manage","retention.view","retention.manage","retention.purge","trash.view","trash.restore","trash.purge","services.manage","organization.folders.view","organization.folders.manage"
]);
const app = express();
// API is reachable only from the internal Docker network; Nginx is its sole trusted proxy.
// Nginx appends the actual client address to X-Forwarded-For.
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(helmet());
app.use(cors({ origin: (origin, callback) => callback(null, !origin || runtimeConfig.origins.includes(origin)) }));

// Per-process IP limit for the single-instance self-hosted deployment.
// Apply it before parsing request bodies to reject excess traffic as early as possible.
// Keep health checks available; authentication and password routes have stricter limits below.
const apiLimiter=rateLimit({
  windowMs:15*60*1000,
  limit:1200,
  standardHeaders:"draft-7",
  legacyHeaders:false,
  skip:req=>req.path==="/health",
  message:{error:"Слишком много запросов. Попробуйте позже."}
});
app.use("/api",apiLimiter);
// API responses may contain personal, operational, or authentication data; never cache them.
app.use("/api",(req,res,next)=>{res.set("Cache-Control","no-store");next();});
app.use(express.json({ limit: "256kb" }));
app.use("/api", ticketCollaborationRouter);
app.use("/api", ticketTeamsRouter);
app.use("/api", serviceCatalogRouter);
app.use("/api", organizationFoldersRouter);
app.use("/api", contractRouter);

const uploadRoot=path.resolve(process.env.UPLOAD_DIR||"/var/lib/serviceflow/uploads");
const allowedDocuments=new Map([
  [".pdf","application/pdf"],[".doc","application/msword"],
  [".docx","application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  [".xls","application/vnd.ms-excel"],
  [".xlsx","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  [".txt","text/plain"],[".csv","text/csv"],
  [".png","image/png"],[".jpg","image/jpeg"],[".jpeg","image/jpeg"]
]);
const objectDocumentUpload=multer({
  storage:multer.diskStorage({
    destination:(req,_file,cb)=>{
      const dir=path.join(uploadRoot,req.user.organization_id,req.params.id);
      fs.mkdir(dir,{recursive:true}).then(()=>cb(null,dir)).catch(cb);
    },
    filename:(_req,file,cb)=>cb(null,randomUUID()+path.extname(file.originalname).toLowerCase())
  }),
  limits:{fileSize:10*1024*1024,files:1},
  fileFilter:(_req,file,cb)=>{
    const ext=path.extname(file.originalname).toLowerCase();
    if(allowedDocuments.get(ext)!==file.mimetype)return cb(new Error("Недопустимый формат файла"));
    cb(null,true);
  }
});
function isDocumentContentValid(filePath,extension){
  return fs.readFile(filePath).then(buffer=>{
    if(!buffer.length)return false;
    const starts=(signature)=>buffer.length>=signature.length&&buffer.subarray(0,signature.length).equals(Buffer.from(signature));
    if(extension===".pdf")return buffer.subarray(0,5).toString("ascii")==="%PDF-";
    if(extension===".png")return starts([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);
    if(extension===".jpg"||extension===".jpeg")return starts([0xff,0xd8,0xff]);
    if(extension===".doc"||extension===".xls")return starts([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1]);
    if(extension===".docx"||extension===".xlsx")return starts([0x50,0x4b,0x03,0x04])||starts([0x50,0x4b,0x05,0x06])||starts([0x50,0x4b,0x07,0x08]);
    if(extension===".txt"||extension===".csv"){
      if(buffer.includes(0))return false;
      try{new TextDecoder("utf-8",{fatal:true}).decode(buffer);return true;}catch{return false;}
    }
    return false;
  });
}
function isPathInside(root,candidate){
  const relative=path.relative(root,candidate);
  return relative!==""&&!relative.startsWith(".."+path.sep)&&relative!==".."&&!path.isAbsolute(relative);
}

function hasTeamTicketAccess(user){
  return user?.role==="admin"||(user?.permissions?.["tickets.view"]===true&&user?.permissions?.["tickets.view_all"]===true);
}
function hasTeamProcurementAccess(user){
  return user?.role==="admin"||(user?.permissions?.["procurement.view"]===true&&user?.permissions?.["procurement.view_all"]===true);
}
async function requireTicketVisibility(req,res,next){
  const result=await query(
    `SELECT t.id FROM tickets t WHERE t.id=$1 AND t.organization_id=$2 AND t.workspace=$6
     AND (
       $5::boolean OR t.assignee_id=$4 OR t.created_by=$4
       OR EXISTS (SELECT 1 FROM ticket_assignees ta WHERE ta.organization_id=t.organization_id AND ta.ticket_id=t.id AND ta.user_id=$4 AND ta.assignment_status IN ('pending','accepted'))
       OR (t.status='new' AND t.assignee_id IS NULL AND (
         t.department_folder_id IS NULL
         OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=t.organization_id AND fm.folder_id=t.department_folder_id AND fm.user_id=$4)
         OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=t.organization_id AND f.id=t.department_folder_id AND f.manager_id=$4)
       ))
       OR EXISTS (
         SELECT 1 FROM organization_folder_members fm
         WHERE fm.organization_id=t.organization_id AND fm.folder_id=t.department_folder_id AND fm.user_id=$4
       )
       OR EXISTS (
         SELECT 1 FROM organization_folders f
         WHERE f.organization_id=t.organization_id AND f.id=t.department_folder_id AND f.manager_id=$4
       )
     )
     AND ($3='admin' OR t.object_id IS NULL
       OR serviceflow_can_access_object($2,$4,t.object_id))`,
    [req.params.id,req.user.organization_id,req.user.role,req.user.id,hasTeamTicketAccess(req.user),req.ticketWorkspace]
  );
  if(!result.rowCount)return res.status(404).json({error:"Заявка не найдена"});
  next();
}
function requireModule(moduleName){
  const enabledByDefault=!["maintenance","reports"].includes(moduleName);
  return async(req,res,next)=>{
    const result=await query(
      "SELECT COALESCE((SELECT (modules->>$2)::boolean FROM organization_settings WHERE organization_id=$1),$3::boolean) AS enabled",
      [req.user.organization_id,moduleName,enabledByDefault]
    );
    if(!result.rows[0].enabled)return res.status(404).json({error:"Этот модуль отключён администратором организации"});
    next();
  };
}
async function requireObjectInOrganization(req,res,next){
  const found=await query(
    `SELECT o.id,o.name FROM objects o WHERE o.id=$1 AND o.organization_id=$2 AND o.is_archived=false AND o.deleted_at IS NULL
     AND ($3='admin' OR serviceflow_can_access_object($2,$4,o.id))`,
    [req.params.id,req.user.organization_id,req.user.role,req.user.id]
  );
  if(!found.rowCount)return res.status(404).json({error:"Объект не найден"});
  req.objectRecord=found.rows[0];next();
}

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Слишком много попыток. Попробуйте позже." } });
const setupLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 5, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Лимит попыток первоначальной настройки исчерпан." } });
const passwordLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Слишком много попыток смены пароля. Попробуйте позже." } });
const publicRequestReadLimiter=rateLimit({windowMs:15*60*1000,limit:90,standardHeaders:"draft-7",legacyHeaders:false,message:{error:"Слишком много запросов. Попробуйте позже."}});
const publicRequestSubmitLimiter=rateLimit({windowMs:15*60*1000,limit:8,standardHeaders:"draft-7",legacyHeaders:false,message:{error:"Слишком много отправок. Попробуйте позже."}});
function newPublicRequestToken(){return randomBytes(32).toString("base64url");}


app.get("/healthz", (_req, res) => {
  res.status(200).json({ status: "ok", service: "serviceflow-api" });
});

app.get("/readyz", async (_req, res) => {
  try { await query("SELECT 1"); res.json({ status: "ready", service: "serviceflow-api" }); }
  catch { res.status(503).json({ status: "unavailable" }); }
});

// Backward-compatible readiness endpoint.

// Public object request links are capabilities: the random token is the only public identifier.
// Never return internal notes, responsible contacts, tickets, or organization structure here.
async function findPublicRequestObject(token,client=query){
  if(typeof token!=="string"||!/^[A-Za-z0-9_-]{40,60}$/.test(token))return null;
  const result=await client(
    `SELECT o.id,o.organization_id,o.name,o.address,o.public_description,o.customer_id,
       org.name AS organization_name,
       COALESCE(s.qr_beta_enabled,false) AS qr_enabled,
       COALESCE(s.company_mobile_phone,'') AS company_mobile_phone,
       COALESCE(s.company_landline_phone,'') AS company_landline_phone,
       COALESCE(s.company_email,'') AS company_email,
       COALESCE(s.dispatcher_mobile_phone,'') AS dispatcher_mobile_phone,
       COALESCE(s.dispatcher_landline_phone,'') AS dispatcher_landline_phone,
       COALESCE(s.dispatcher_email,'') AS dispatcher_email,
       EXISTS(
         SELECT 1 FROM contract_objects co
         JOIN contracts c ON c.id=co.contract_id AND c.organization_id=co.organization_id
         WHERE co.organization_id=o.organization_id AND co.object_id=o.id
           AND c.status='active' AND c.start_date<=CURRENT_DATE AND c.end_date>=CURRENT_DATE
           AND (c.terminated_at IS NULL OR c.terminated_at>CURRENT_DATE)
       ) AS contract_active
     FROM objects o
     JOIN organizations org ON org.id=o.organization_id
     LEFT JOIN organization_settings s ON s.organization_id=o.organization_id
     WHERE o.public_request_token=$1 AND o.is_archived=false AND o.deleted_at IS NULL`,
    [token]
  );
  return result.rows[0]||null;
}
app.get("/api/public/requests/:token",publicRequestReadLimiter,async(req,res)=>{
  const object=await findPublicRequestObject(req.params.token);
  if(!object||!object.qr_enabled)return res.status(404).json({error:"Публичная форма недоступна"});
  res.set("Cache-Control","no-store");
  const serviceTypes=await query(
    `SELECT t.id,t.name,t.description,t.requires_object,t.requires_location,d.name AS direction_name
     FROM service_request_types t
     JOIN service_directions d ON d.id=t.direction_id AND d.organization_id=t.organization_id AND d.is_active=true
     WHERE t.organization_id=$1 AND t.is_active=true
       AND (NOT EXISTS (SELECT 1 FROM service_request_type_folders tf WHERE tf.organization_id=t.organization_id AND tf.request_type_id=t.id)
         OR EXISTS (SELECT 1 FROM service_request_type_folders tf JOIN organization_folders f ON f.id=tf.folder_id AND f.organization_id=tf.organization_id AND f.is_active=true WHERE tf.organization_id=t.organization_id AND tf.request_type_id=t.id))
     ORDER BY d.sort_order,lower(d.name),t.sort_order,lower(t.name)`,
    [object.organization_id]
  );
  res.json({
    enabled:true,contractActive:object.contract_active,
    object:{name:object.name,address:object.address||"",description:object.public_description||""},
    organizationName:object.organization_name,
    serviceTypes:serviceTypes.rows.map(item=>({id:item.id,name:item.name,directionName:item.direction_name,requiresLocation:item.requires_location})),
    companyContacts:{mobilePhone:object.company_mobile_phone,landlinePhone:object.company_landline_phone,email:object.company_email},
    dispatcherContacts:{mobilePhone:object.dispatcher_mobile_phone,landlinePhone:object.dispatcher_landline_phone,email:object.dispatcher_email}
  });
});
app.post("/api/public/requests/:token",publicRequestSubmitLimiter,async(req,res)=>{
  const parsed=z.object({
    requesterName:z.string().trim().min(2).max(120),
    requesterPhone:z.string().trim().min(5).max(50),
    description:z.string().trim().min(5).max(5000),
    reportedPriority:z.enum(["low","normal","high"]),
    occurredOn:z.string().refine(isValidDateInput).optional(),
    serviceRequestTypeId:z.string().uuid().nullable().optional(),
    locationText:z.string().trim().max(250).optional().default("")
  }).strict().safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Заполните ФИО, телефон и описание проблемы"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const object=await findPublicRequestObject(req.params.token,(sql,params)=>client.query(sql,params));
    if(!object||!object.qr_enabled){await client.query("ROLLBACK");return res.status(404).json({error:"Публичная форма недоступна"});}
    if(!object.contract_active){await client.query("ROLLBACK");return res.status(409).json({error:"Договор обслуживания завершён. Приём заявок через эту форму временно недоступен. Для обращения свяжитесь с компанией или диспетчерской."});}
    const publicMode=await client.query("SELECT operating_mode FROM organization_settings WHERE organization_id=$1 FOR SHARE",[object.organization_id]);
    if(!publicMode.rowCount||!["service_provider","hybrid"].includes(publicMode.rows[0].operating_mode)){
      await client.query("ROLLBACK");
      return res.status(409).json({error:"Приём внешних заявок отключён для этой организации."});
    }
    const routing=await resolveTicketRouting(client,object.organization_id,parsed.data.serviceRequestTypeId||null,null,true);
    if(routing.error){await client.query("ROLLBACK");return res.status(400).json({error:routing.error});}
    if(routing.requiresLocation&&!parsed.data.locationText.trim()){await client.query("ROLLBACK");return res.status(400).json({error:"Укажите помещение или место, где возникла проблема"});}
    const responsible=await client.query(
      `SELECT cc.full_name,cc.phone FROM object_responsibles r
       JOIN customer_contacts cc ON cc.id=r.contact_id AND cc.organization_id=r.organization_id
       WHERE r.organization_id=$1 AND r.object_id=$2 AND cc.is_active=true
       ORDER BY cc.full_name LIMIT 1`,
      [object.organization_id,object.id]
    );
    const legacy=responsible.rowCount?null:await client.query(
      "SELECT contact_name AS full_name,contact_phone AS phone FROM objects WHERE id=$1 AND organization_id=$2",
      [object.id,object.organization_id]
    );
    const contact=responsible.rows[0]||legacy?.rows[0]||{};
    const reportedPriority=parsed.data.reportedPriority;
    const internalPriority=reportedPriority==="low"?"low":"normal";
    const reviewStatus=reportedPriority==="high"?"pending":"not_required";
    const title=parsed.data.description.replace(/\s+/g," ").slice(0,160);
    const inserted=await client.query(
      `INSERT INTO tickets(organization_id,object_id,title,description,status,priority,created_by,
        requester_name,requester_phone,responsible_name,responsible_phone,source,occurred_on,
        reported_priority,priority_review_status,service_request_type_id,department_folder_id,location_text,default_team_id,workspace)
       VALUES($1,$2,$3,$4,'new',$5,NULL,$6,$7,$8,$9,'public',$10::date,$11,$12,$13,$14,$15,$16,$17)
       RETURNING id,number,created_at`,
      [object.organization_id,object.id,title,parsed.data.description,internalPriority,
       parsed.data.requesterName,parsed.data.requesterPhone,contact.full_name||null,contact.phone||null,
       parsed.data.occurredOn||new Date().toISOString().slice(0,10),reportedPriority,reviewStatus,routing.requestTypeId,routing.folderId,parsed.data.locationText,routing.defaultTeamId,"external"]
    );
    const ticket=inserted.rows[0];
    await client.query(
      "INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,NULL,'ticket.created_public','ticket',$2,$3)",
      [object.organization_id,ticket.id,JSON.stringify({source:"public",reportedPriority,occurredOn:parsed.data.occurredOn||null,serviceRequestTypeId:routing.requestTypeId,departmentFolderId:routing.folderId,locationText:parsed.data.locationText||""})]
    );
    if(routing.folderId){
      await client.query(
        `INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id)
         SELECT DISTINCT $1,recipients.user_id,'Новая заявка в подразделении',$2,'ticket',$3::uuid
         FROM (
           SELECT fm.user_id FROM organization_folder_members fm
           WHERE fm.organization_id=$1 AND fm.folder_id=$4
           UNION
           SELECT f.manager_id FROM organization_folders f
           WHERE f.organization_id=$1 AND f.id=$4 AND f.manager_id IS NOT NULL
           UNION
           SELECT m.user_id FROM memberships m
           WHERE m.organization_id=$1 AND m.is_active=true
             AND (m.role='admin' OR m.permissions @> '{"tickets.view":true,"tickets.view_all":true}'::jsonb)
           UNION
           SELECT $5::uuid WHERE $5::uuid IS NOT NULL
         ) recipients`,
        [object.organization_id,`Заявка №${ticket.number} · ${object.name}`,ticket.id,routing.folderId,null]
      );
    }else{
      await client.query(
        "INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) VALUES($1,NULL,$2,$3,'ticket',$4)",
        [object.organization_id,reportedPriority==="high"?"Новая заявка: высокая срочность требует проверки":"Новая заявка через публичную ссылку",`Заявка №${ticket.number} · ${object.name}`,ticket.id]
      );
    }
    await client.query("COMMIT");
    res.status(201).json({created:true,number:ticket.number,receivedAt:ticket.created_at});
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});

app.get("/api/health", async (_req, res) => {
  try { await query("SELECT 1"); res.json({ status: "ok", service: "serviceflow-api" }); }
  catch { res.status(503).json({ status: "unavailable" }); }
});

app.get("/api/setup/status", async (_req,res) => {
  const result=await query("SELECT EXISTS(SELECT 1 FROM organizations) AS initialized");
  res.json({initialized:result.rows[0].initialized});
});

function isTrustedAuthOrigin(req) {
  const origin=req.get("origin");
  if(!origin)return false;
  const sameOrigin=`${req.protocol}://${req.get("host")}`;
  return origin===sameOrigin||runtimeConfig.origins.includes(origin);
}

function isSetupTokenValid(candidate) {
  const expected = process.env.SETUP_TOKEN || "";
  if (expected.length < 24 || typeof candidate !== "string") return false;
  const expectedHash = createHash("sha256").update(expected).digest();
  const candidateHash = createHash("sha256").update(candidate).digest();
  return timingSafeEqual(candidateHash, expectedHash);
}

app.post("/api/setup/initialize", setupLimiter, async (req, res) => {
  if (!isSetupTokenValid(req.body?.setupToken)) return res.status(403).json({ error: "Неверный код первоначальной настройки" });
  const parsed = z.object({
    login:z.string().trim().min(3).max(40).regex(/^[A-Za-zА-Яа-яЁё0-9._-]+$/),
    password:z.string().min(1).max(200),
    operatingMode:z.enum(["internal","service_provider","hybrid"]).optional().default("service_provider")
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Укажите логин и пароль" });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(73190422)");
    // Setup is a one-time database bootstrap, not a user-count check.
    // Keep it permanently closed once the first organization has been created,
    // even if every user account is later removed.
    const initialized = await client.query("SELECT EXISTS (SELECT 1 FROM organizations) AS done");
    if (initialized.rows[0].done) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Первоначальная настройка уже выполнена" });
    }
    const org = await client.query(
      "INSERT INTO organizations(name,slug) VALUES($1,$2) RETURNING id",
      ["ServiceFlow", "serviceflow"]
    );
    await client.query(
      "INSERT INTO organization_settings(organization_id,operating_mode) VALUES($1,$2)",
      [org.rows[0].id,parsed.data.operatingMode]
    );
    for (const [role, permissions] of Object.entries(defaultRolePermissions)) {
      await client.query("INSERT INTO role_permissions(organization_id,role,permissions) VALUES($1,$2,$3::jsonb)",
        [org.rows[0].id,role,JSON.stringify(permissions)]);
    }
    const hash = await bcrypt.hash(parsed.data.password, 12);
    const user = await client.query(
      "INSERT INTO users(username,email,full_name,password_hash) VALUES($1,NULL,$2,$3) RETURNING id,username,full_name",
      [parsed.data.login.toLowerCase(), "Администратор", hash]
    );
    const membership = await client.query(
      "INSERT INTO memberships(organization_id,user_id,role,permissions) VALUES($1,$2,'admin','{}') RETURNING organization_id,role,session_version",
      [org.rows[0].id, user.rows[0].id]
    );
    await client.query("COMMIT");
    const token=await issueSession(user.rows[0],membership.rows[0],res);
    res.status(201).json({ user: { id:user.rows[0].id,login:user.rows[0].username,fullName:user.rows[0].full_name,role:"admin" }, organization: { id: org.rows[0].id, name: "ServiceFlow" }, token });
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.code === "23505") return res.status(409).json({ error: "Первоначальная настройка уже выполнена" });
    console.error("setup failed", error.message);
    res.status(500).json({ error: "Не удалось создать администратора" });
  } finally { client.release(); }
});

app.post("/api/auth/login", authLimiter, async (req, res) => {
  const parsed = z.object({
    login: z.string().trim().min(1).max(254),
    password: z.string().min(1).max(200),
    organizationSlug: z.string().trim().min(1).max(80).optional().default("serviceflow")
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Укажите организацию, логин и пароль" });
  const login = parsed.data.login.toLowerCase();
  const result = await query(
    `SELECT u.id,u.username,u.email,u.full_name,u.password_hash,m.organization_id,m.role,m.session_version
     FROM users u JOIN memberships m ON m.user_id=u.id
     JOIN organizations o ON o.id=m.organization_id
     WHERE (lower(u.username)=$1 OR lower(u.email)=$1) AND o.slug=$2 AND u.is_active=true AND m.is_active=true LIMIT 1`,
    [login, parsed.data.organizationSlug]
  );
  const user = result.rows[0];
  if (!user || !(await bcrypt.compare(parsed.data.password, user.password_hash))) {
    return res.status(401).json({ error: "Неверный логин или пароль" });
  }
  const token=await issueSession(user,user,res);
  res.json({ token, user: { id:user.id,login:user.username,fullName:user.full_name,role:user.role } });
});

const refreshLimiter=rateLimit({windowMs:15*60*1000,limit:60,standardHeaders:"draft-7",legacyHeaders:false,message:{error:"Слишком частые попытки продления сессии. Повторите позже."}});

app.post("/api/auth/refresh",refreshLimiter,async(req,res)=>{
  if(!isTrustedAuthOrigin(req))return res.status(403).json({error:"Источник запроса не подтверждён"});
  const refreshToken=readRefreshCookie(req);
  if(!refreshToken){clearRefreshCookie(res);return res.status(401).json({error:"Сессия завершилась. Войдите снова."});}
  const result=await rotateRefreshSession(refreshToken,res);
  if(!result)return res.status(401).json({error:"Сессия завершилась или была отозвана. Войдите снова."});
  if(result.rotated)return res.status(409).json({error:"Сессия уже обновляется в другой вкладке. Повторите запрос."});
  res.json({token:result.token});
});

app.post("/api/auth/logout",async(req,res)=>{
  if(!isTrustedAuthOrigin(req))return res.status(403).json({error:"Источник запроса не подтверждён"});
  await revokeRefreshSession(readRefreshCookie(req));
  clearRefreshCookie(res);
  res.json({loggedOut:true});
});

app.get("/api/auth/me", requireAuth, (req,res) => {
  const u=req.user;
  res.json({ id:u.id,login:u.username,email:u.email,fullName:u.full_name,role:u.role,organizationId:u.organization_id,permissions:u.permissions });
});

app.patch("/api/auth/password", requireAuth, passwordLimiter, async (req,res) => {
  const parsed=z.object({currentPassword:z.string().min(1).max(200),newPassword:z.string().min(1).max(200)}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Укажите новый пароль"});
  const current=await query("SELECT password_hash FROM users WHERE id=$1",[req.user.id]);
  if(!current.rowCount||!(await bcrypt.compare(parsed.data.currentPassword,current.rows[0].password_hash)))
    return res.status(400).json({error:"Текущий пароль указан неверно"});
  if(await bcrypt.compare(parsed.data.newPassword,current.rows[0].password_hash))
    return res.status(400).json({error:"Новый пароль должен отличаться от текущего"});
  const passwordHash=await bcrypt.hash(parsed.data.newPassword,12);
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    await client.query("UPDATE users SET password_hash=$1,password_changed_at=now() WHERE id=$2",[passwordHash,req.user.id]);
    await client.query("UPDATE memberships SET session_version=session_version+1 WHERE user_id=$1",[req.user.id]);
    await client.query("UPDATE refresh_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL",[req.user.id]);
    await client.query("COMMIT");
  }catch(error){
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  }finally{
    client.release();
  }
  clearRefreshCookie(res);
  res.json({changed:true,reauthenticationRequired:true});
});

app.get("/api/settings",requireAuth,async(req,res)=>{
  await query("INSERT INTO organization_settings(organization_id) VALUES($1) ON CONFLICT(organization_id) DO NOTHING",[req.user.organization_id]);
  const result=await query("SELECT o.name AS organization_name,s.modules,s.operating_mode,s.updated_at FROM organization_settings s JOIN organizations o ON o.id=s.organization_id WHERE s.organization_id=$1",[req.user.organization_id]);
  res.json(result.rows[0]);
});


app.patch("/api/settings/operating-mode",requireAuth,requirePermission("settings.manage"),async(req,res)=>{
  const parsed=z.object({operatingMode:z.enum(["internal","service_provider","hybrid"])}).strict().safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Выберите режим работы организации"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    await client.query("INSERT INTO organization_settings(organization_id) VALUES($1) ON CONFLICT(organization_id) DO NOTHING",[req.user.organization_id]);
    await client.query("SELECT operating_mode FROM organization_settings WHERE organization_id=$1 FOR UPDATE",[req.user.organization_id]);
    const ticketCounts=await client.query(
      `SELECT count(*) FILTER (WHERE workspace='internal')::int AS internal_count,
         count(*) FILTER (WHERE workspace='external')::int AS external_count,
         count(*) FILTER (WHERE workspace IS NULL)::int AS unclassified_count
       FROM tickets WHERE organization_id=$1`,
      [req.user.organization_id]
    );
    const modeChange=resolveOperatingModeChange({
      requestedMode:parsed.data.operatingMode,
      internalCount:ticketCounts.rows[0].internal_count,
      externalCount:ticketCounts.rows[0].external_count,
      unclassifiedCount:ticketCounts.rows[0].unclassified_count
    });
    if(!modeChange.ok){
      await client.query("ROLLBACK");
      return res.status(409).json({
        code:modeChange.error,
        hiddenCount:modeChange.hiddenCount,
        error:parsed.data.operatingMode==="internal"
          ?"Нельзя отключить внешнюю работу: в ней есть заявки. Сначала классифицируйте или перенесите их."
          :"Нельзя отключить внутреннюю работу: в ней есть заявки. Сначала классифицируйте или перенесите их."
      });
    }
    const result=await client.query(
      "UPDATE organization_settings SET operating_mode=$1,updated_at=now() WHERE organization_id=$2 RETURNING operating_mode,updated_at",
      [parsed.data.operatingMode,req.user.organization_id]
    );
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'organization.operating_mode_updated','organization',$3,$4)",
      [req.user.organization_id,req.user.id,req.user.organization_id,JSON.stringify({operatingMode:result.rows[0].operating_mode})]);
    await client.query("COMMIT");
    res.json(result.rows[0]);
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});

app.get("/api/settings/contacts",requireAuth,async(req,res)=>{
  if(req.user.role!=="admin")return res.status(403).json({error:"Контакты компании может изменять только администратор"});
  await query("INSERT INTO organization_settings(organization_id) VALUES($1) ON CONFLICT(organization_id) DO NOTHING",[req.user.organization_id]);
  const result=await query(
    `SELECT company_mobile_phone,company_landline_phone,company_email,
      dispatcher_mobile_phone,dispatcher_landline_phone,dispatcher_email
     FROM organization_settings WHERE organization_id=$1`,
    [req.user.organization_id]
  );
  const row=result.rows[0]||{};
  res.json({contacts:{
    companyMobilePhone:row.company_mobile_phone||"",
    companyLandlinePhone:row.company_landline_phone||"",
    companyEmail:row.company_email||"",
    dispatcherMobilePhone:row.dispatcher_mobile_phone||"",
    dispatcherLandlinePhone:row.dispatcher_landline_phone||"",
    dispatcherEmail:row.dispatcher_email||""
  }});
});

app.patch("/api/settings/contacts",requireAuth,async(req,res)=>{
  if(req.user.role!=="admin")return res.status(403).json({error:"Контакты компании может изменять только администратор"});
  const parsed=z.object({
    companyMobilePhone:z.string().trim().max(50),
    companyLandlinePhone:z.string().trim().max(50),
    companyEmail:z.string().trim().max(254).email().or(z.literal("")),
    dispatcherMobilePhone:z.string().trim().max(50),
    dispatcherLandlinePhone:z.string().trim().max(50),
    dispatcherEmail:z.string().trim().max(254).email().or(z.literal(""))
  }).strict().safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Проверьте телефоны и адреса электронной почты"});
  const v=parsed.data,client=await pool.connect();
  try{
    await client.query("BEGIN");
    await client.query("INSERT INTO organization_settings(organization_id) VALUES($1) ON CONFLICT(organization_id) DO NOTHING",[req.user.organization_id]);
    const result=await client.query(
      `UPDATE organization_settings SET
        company_mobile_phone=$1,company_landline_phone=$2,company_email=$3,
        dispatcher_mobile_phone=$4,dispatcher_landline_phone=$5,dispatcher_email=$6,updated_at=now()
       WHERE organization_id=$7
       RETURNING company_mobile_phone,company_landline_phone,company_email,
        dispatcher_mobile_phone,dispatcher_landline_phone,dispatcher_email`,
      [v.companyMobilePhone,v.companyLandlinePhone,v.companyEmail,v.dispatcherMobilePhone,v.dispatcherLandlinePhone,v.dispatcherEmail,req.user.organization_id]
    );
    await client.query(
      "INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'organization.contacts_updated','organization',$1,$3)",
      [req.user.organization_id,req.user.id,JSON.stringify({updated:true})]
    );
    await client.query("COMMIT");
    const row=result.rows[0];
    res.json({contacts:{
      companyMobilePhone:row.company_mobile_phone,
      companyLandlinePhone:row.company_landline_phone,
      companyEmail:row.company_email,
      dispatcherMobilePhone:row.dispatcher_mobile_phone,
      dispatcherLandlinePhone:row.dispatcher_landline_phone,
      dispatcherEmail:row.dispatcher_email
    }});
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});

app.get("/api/settings/qr",requireAuth,async(req,res)=>{
  if(req.user.role!=="admin")return res.status(403).json({error:"QR beta может настраивать только администратор"});
  await query("INSERT INTO organization_settings(organization_id) VALUES($1) ON CONFLICT(organization_id) DO NOTHING",[req.user.organization_id]);
  const result=await query("SELECT qr_beta_enabled FROM organization_settings WHERE organization_id=$1",[req.user.organization_id]);
  res.json({enabled:result.rows[0]?.qr_beta_enabled===true});
});
app.patch("/api/settings/qr",requireAuth,async(req,res)=>{
  if(req.user.role!=="admin")return res.status(403).json({error:"QR beta может настраивать только администратор"});
  const parsed=z.object({enabled:z.boolean()}).strict().safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Укажите состояние QR beta"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    await client.query("INSERT INTO organization_settings(organization_id) VALUES($1) ON CONFLICT(organization_id) DO NOTHING",[req.user.organization_id]);
    await client.query("UPDATE organization_settings SET qr_beta_enabled=$1,updated_at=now() WHERE organization_id=$2",[parsed.data.enabled,req.user.organization_id]);
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,$3,'organization',$1,$4)",
      [req.user.organization_id,req.user.id,parsed.data.enabled?"qr.beta_enabled":"qr.beta_disabled",JSON.stringify({enabled:parsed.data.enabled})]);
    await client.query("COMMIT");
    res.json({enabled:parsed.data.enabled});
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});

app.patch("/api/settings/modules",requireAuth,requirePermission("settings.manage"),async(req,res)=>{
  const parsed=z.object({modules:z.record(z.string(),z.boolean())}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Проверьте настройки модулей"});
  const allowed=new Set(["maintenance","procurement","documents","feedback","reports","calendar"]);
  if(Object.entries(parsed.data.modules).some(([key,value])=>!allowed.has(key)&&!(key==="maintenance"&&value===false)))return res.status(400).json({error:"Этот модуль пока недоступен для включения"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    await client.query("INSERT INTO organization_settings(organization_id) VALUES($1) ON CONFLICT(organization_id) DO NOTHING",[req.user.organization_id]);
    const result=await client.query("UPDATE organization_settings SET modules=modules||$1::jsonb,updated_at=now() WHERE organization_id=$2 RETURNING modules,updated_at",
      [JSON.stringify(parsed.data.modules),req.user.organization_id]);
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'organization.modules_updated','organization',$3,$4)",
      [req.user.organization_id,req.user.id,req.user.organization_id,JSON.stringify({modules:result.rows[0].modules})]);
    await client.query("COMMIT");
    res.json(result.rows[0]);
  }catch(error){
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  }finally{
    client.release();
  }
});

app.get("/api/tickets", requireAuth, requireTicketWorkspace, requirePermission("tickets.view"), async (req,res) => {
  const result=await query(
    `SELECT t.id,t.number,t.title,t.description,t.status,t.priority,t.non_completion_reason,t.object_id,t.planned_at,t.deadline_at,t.created_at,t.assignee_id,
      t.requester_name,t.requester_phone,t.responsible_contact_id,t.responsible_name,t.responsible_phone,t.source,t.occurred_on,t.reported_priority,t.priority_review_status,t.priority_reviewed_at,t.priority_review_reason,
      t.service_request_type_id,t.department_folder_id,t.location_text,t.default_team_id,
      o.name AS object_name,u.full_name AS assignee_name,
      srt.name AS service_request_type_name,sd.name AS service_direction_name,department.name AS department_folder_name
     FROM tickets t LEFT JOIN objects o ON o.id=t.object_id AND o.organization_id=t.organization_id
     LEFT JOIN users u ON u.id=t.assignee_id
     LEFT JOIN service_request_types srt ON srt.id=t.service_request_type_id AND srt.organization_id=t.organization_id
     LEFT JOIN service_directions sd ON sd.id=srt.direction_id AND sd.organization_id=t.organization_id
     LEFT JOIN organization_folders department ON department.id=t.department_folder_id AND department.organization_id=t.organization_id
     WHERE t.organization_id=$1 AND t.workspace=$5 AND (
       $4::boolean OR t.assignee_id=$2 OR t.created_by=$2
       OR EXISTS (SELECT 1 FROM ticket_assignees ta WHERE ta.organization_id=t.organization_id AND ta.ticket_id=t.id AND ta.user_id=$2 AND ta.assignment_status IN ('pending','accepted'))
       OR (t.status='new' AND t.assignee_id IS NULL AND (
         t.department_folder_id IS NULL
         OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=t.organization_id AND fm.folder_id=t.department_folder_id AND fm.user_id=$2)
         OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=t.organization_id AND f.id=t.department_folder_id AND f.manager_id=$2)
       ))
       OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=t.organization_id AND fm.folder_id=t.department_folder_id AND fm.user_id=$2)
       OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=t.organization_id AND f.id=t.department_folder_id AND f.manager_id=$2)
     )
       AND ($3='admin' OR t.object_id IS NULL OR serviceflow_can_access_object($1,$2,t.object_id))
     ORDER BY t.created_at DESC LIMIT 200`,
    [req.user.organization_id,req.user.id,req.user.role,hasTeamTicketAccess(req.user),req.ticketWorkspace]
  );
  res.json({items:result.rows});
});

async function resolveTicketRouting(db, organizationId, requestTypeId, folderId, allowUnrouted = false) {
  if (!requestTypeId) {
    if (folderId) return { error: "Сначала выберите вид обращения" };
    return { requestTypeId: null, folderId: null, defaultTeamId: null };
  }
  const type = await db.query(
    `SELECT t.id,t.requires_object,t.requires_location,team.id AS default_team_id
     FROM service_request_types t
     LEFT JOIN staff_teams team ON team.id=t.default_team_id AND team.organization_id=t.organization_id AND team.is_active=true
     WHERE t.id=$1 AND t.organization_id=$2 AND t.is_active=true
       AND EXISTS (SELECT 1 FROM service_directions d WHERE d.id=t.direction_id AND d.organization_id=$2 AND d.is_active=true)`,
    [requestTypeId, organizationId]
  );
  if (!type.rowCount) return { error: "Вид обращения не найден или находится в архиве" };
  const allowed = await db.query(
    `SELECT f.id FROM service_request_type_folders tf
     JOIN organization_folders f ON f.id=tf.folder_id AND f.organization_id=tf.organization_id AND f.is_active=true
     WHERE tf.organization_id=$1 AND tf.request_type_id=$2 ORDER BY f.sort_order,lower(f.name)`,
    [organizationId, requestTypeId]
  );
  if (!allowed.rowCount) {
    const configured = await db.query("SELECT 1 FROM service_request_type_folders WHERE organization_id=$1 AND request_type_id=$2 LIMIT 1", [organizationId, requestTypeId]);
    if (configured.rowCount) return { error: "Все подразделения для этого вида обращения архивированы. Обновите настройки каталога услуг." };
    if (folderId) return { error: "Для этого вида обращения подразделение не настроено" };
    return { requestTypeId, folderId: null, requiresObject: type.rows[0].requires_object, requiresLocation: type.rows[0].requires_location, defaultTeamId: type.rows[0].default_team_id };
  }
  if (folderId) {
    if (!allowed.rows.some(row => row.id === folderId)) return { error: "Выбранное подразделение не выполняет этот вид обращения" };
    return { requestTypeId, folderId, requiresObject: type.rows[0].requires_object, requiresLocation: type.rows[0].requires_location, defaultTeamId: type.rows[0].default_team_id };
  }
  if (allowed.rowCount === 1) return { requestTypeId, folderId: allowed.rows[0].id, requiresObject: type.rows[0].requires_object, requiresLocation: type.rows[0].requires_location, defaultTeamId: type.rows[0].default_team_id };
  if (allowUnrouted) return { requestTypeId, folderId: null, requiresObject: type.rows[0].requires_object, requiresLocation: type.rows[0].requires_location, defaultTeamId: type.rows[0].default_team_id };
  return { error: "Выберите подразделение, которое будет выполнять заявку" };
}

app.post("/api/tickets", requireAuth, requireTicketWorkspace, requirePermission("tickets.create"), async (req,res) => {
  const parsed=z.object({
    title:z.string().trim().min(2).max(180),
    description:z.string().max(10000).optional(),
    locationText:z.string().trim().max(250).optional().default(""),
    objectId:z.string().uuid().optional().nullable(),
    priority:z.enum(["low","normal","high","critical"]).optional(),
    plannedAt:z.string().datetime().optional().nullable(),
    deadlineAt:z.string().datetime().optional().nullable(),
    requesterName:z.string().trim().min(2).max(120),
    requesterPhone:z.string().trim().min(5).max(50),
    responsibleContactId:z.string().uuid().nullable().optional(),
    serviceRequestTypeId:z.string().uuid().nullable().optional(),
    departmentFolderId:z.string().uuid().nullable().optional()
  }).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Проверьте данные заявки"});
  const v=parsed.data;
  let objectCustomerId=null;
  if(v.objectId){
    const object=await query(
      `SELECT o.id,o.customer_id FROM objects o WHERE o.id=$1 AND o.organization_id=$2 AND o.deleted_at IS NULL AND o.is_archived=false
       AND ($3='admin' OR serviceflow_can_access_object($2,$4,o.id))`,
      [v.objectId,req.user.organization_id,req.user.role,req.user.id]
    );
    if(!object.rowCount) return res.status(400).json({error:"Объект недоступен или не найден"});
    objectCustomerId=object.rows[0].customer_id;
  }
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const modeLock=await client.query("SELECT operating_mode FROM organization_settings WHERE organization_id=$1 FOR SHARE",[req.user.organization_id]);
    const currentScope=resolveWorkspaceScope({operatingMode:modeLock.rows[0]?.operating_mode,requestedWorkspace:req.ticketWorkspace});
    if(!currentScope.ok){
      await client.query("ROLLBACK");
      return res.status(409).json({error:"Режим работы организации изменился. Обновите страницу и выберите рабочее пространство заново."});
    }
    if(objectCustomerId){
      const customerLock=await client.query("SELECT id FROM customers WHERE id=$1 AND organization_id=$2 AND deleted_at IS NULL FOR UPDATE",[objectCustomerId,req.user.organization_id]);
      if(!customerLock.rowCount){await client.query("ROLLBACK");return res.status(409).json({error:"Контрагент уже удалён или проходит окончательную очистку"});}
    }
    const routing=await resolveTicketRouting(client,req.user.organization_id,v.serviceRequestTypeId||null,v.departmentFolderId||null);
    if(routing.error){await client.query("ROLLBACK");return res.status(400).json({error:routing.error});}
    if(routing.requiresObject&&!v.objectId){await client.query("ROLLBACK");return res.status(400).json({error:"Для выбранного вида обращения необходимо указать объект"});}
    if(routing.requiresLocation&&!v.locationText.trim()){await client.query("ROLLBACK");return res.status(400).json({error:"Для выбранного вида обращения укажите помещение или место"});}
    let responsible=null;
    if(v.responsibleContactId){
      const contact=await client.query(
        `SELECT cc.id,cc.full_name,cc.phone FROM object_responsibles r
         JOIN customer_contacts cc ON cc.id=r.contact_id AND cc.organization_id=r.organization_id
         WHERE r.organization_id=$1 AND r.object_id=$2 AND r.contact_id=$3 AND cc.is_active=true`,
        [req.user.organization_id,v.objectId,v.responsibleContactId]
      );
      if(!contact.rowCount){await client.query("ROLLBACK");return res.status(400).json({error:"Ответственный не закреплён за выбранным объектом"});}
      responsible=contact.rows[0];
    }else if(v.objectId){
      const contact=await client.query(
        `SELECT cc.id,cc.full_name,cc.phone FROM object_responsibles r
         JOIN customer_contacts cc ON cc.id=r.contact_id AND cc.organization_id=r.organization_id
         WHERE r.organization_id=$1 AND r.object_id=$2 AND cc.is_active=true ORDER BY cc.full_name LIMIT 1`,
        [req.user.organization_id,v.objectId]
      );
      responsible=contact.rows[0]||null;
      if(!responsible){const legacy=await client.query("SELECT contact_name AS full_name,contact_phone AS phone FROM objects WHERE organization_id=$1 AND id=$2",[req.user.organization_id,v.objectId]);responsible=legacy.rows[0]||null;}
    }
    const result=await client.query(
      `INSERT INTO tickets(organization_id,object_id,title,description,priority,planned_at,deadline_at,created_by,requester_name,requester_phone,responsible_contact_id,responsible_name,responsible_phone,service_request_type_id,department_folder_id,location_text,default_team_id,workspace)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       RETURNING id,number,title,description,status,priority,planned_at,deadline_at,created_at,requester_name,requester_phone,responsible_contact_id,responsible_name,responsible_phone,service_request_type_id,department_folder_id,location_text,default_team_id`,
      [req.user.organization_id,v.objectId||null,v.title,v.description||"",v.priority||"normal",v.plannedAt||null,v.deadlineAt||null,req.user.id,v.requesterName||null,v.requesterPhone||null,responsible?.id||null,responsible?.full_name||null,responsible?.phone||null,routing.requestTypeId,routing.folderId,v.locationText,routing.defaultTeamId,req.ticketWorkspace]
    );
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'ticket.created','ticket',$3,$4)",
      [req.user.organization_id,req.user.id,result.rows[0].id,JSON.stringify({serviceRequestTypeId:routing.requestTypeId,departmentFolderId:routing.folderId,locationText:v.locationText||""})]);
    if(routing.folderId){
      await client.query(
        `INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id)
         SELECT DISTINCT $1,recipients.user_id,'Новая заявка в подразделении',$2,'ticket',$3::uuid
         FROM (
           SELECT fm.user_id FROM organization_folder_members fm
           WHERE fm.organization_id=$1 AND fm.folder_id=$4
           UNION
           SELECT f.manager_id FROM organization_folders f
           WHERE f.organization_id=$1 AND f.id=$4 AND f.manager_id IS NOT NULL
           UNION
           SELECT m.user_id FROM memberships m
           WHERE m.organization_id=$1 AND m.is_active=true
             AND (m.role='admin' OR m.permissions @> '{"tickets.view":true,"tickets.view_all":true}'::jsonb)
           UNION
           SELECT $5::uuid WHERE $5::uuid IS NOT NULL
         ) recipients`,
        [req.user.organization_id,`Заявка №${result.rows[0].number} · ${result.rows[0].title}`,result.rows[0].id,routing.folderId,req.user.id]
      );
    }else{
      await client.query("INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) VALUES($1,NULL,'Создана новая заявка',$2,'ticket',$3)",
        [req.user.organization_id,result.rows[0].title,result.rows[0].id]);
    }
    await client.query("COMMIT");
    res.status(201).json(result.rows[0]);
  }catch(error){
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  }finally{
    client.release();
  }
});



async function resolveCustomerDepartment(client, organizationId, customerId, departmentName) {
  const name=String(departmentName||"").trim();
  if(!name)return null;
  if(!customerId)throw Object.assign(new Error("Сначала выберите заказчика для подразделения"),{status:400});
  const result=await client.query(
    `INSERT INTO customer_departments(organization_id,customer_id,name)
     VALUES($1,$2,$3)
     ON CONFLICT (organization_id,customer_id,(lower(name)))
     DO UPDATE SET name=EXCLUDED.name
     RETURNING id`,
    [organizationId,customerId,name]
  );
  return result.rows[0].id;
}


app.get("/api/customer-groups", requireAuth, requirePermission("objects.view"), async (req,res) => {
  const result=await query(
    `SELECT g.id,g.name,count(c.id)::int AS customer_count
     FROM customer_groups g
     LEFT JOIN customers c ON c.organization_id=g.organization_id AND c.group_id=g.id AND c.is_archived=false AND c.deleted_at IS NULL
       AND ($2='admin' OR NOT EXISTS (SELECT 1 FROM objects o WHERE o.organization_id=c.organization_id AND o.customer_id=c.id AND o.is_archived=false)
         OR EXISTS (SELECT 1 FROM objects o WHERE o.organization_id=c.organization_id AND o.customer_id=c.id AND o.is_archived=false AND serviceflow_can_access_object($1,$3,o.id)))
     WHERE g.organization_id=$1 AND g.deleted_at IS NULL AND ($2='admin' OR EXISTS (
       SELECT 1 FROM customers c2 WHERE c2.organization_id=g.organization_id AND c2.group_id=g.id AND c2.is_archived=false AND c2.deleted_at IS NULL
         AND (NOT EXISTS (SELECT 1 FROM objects o2 WHERE o2.organization_id=c2.organization_id AND o2.customer_id=c2.id AND o2.is_archived=false)
           OR EXISTS (SELECT 1 FROM objects o2 WHERE o2.organization_id=c2.organization_id AND o2.customer_id=c2.id AND o2.is_archived=false AND serviceflow_can_access_object($1,$3,o2.id)))
     ))
     GROUP BY g.id,g.name ORDER BY lower(g.name)`,
    [req.user.organization_id,req.user.role,req.user.id]
  );
  res.json({items:result.rows});
});
app.post("/api/customer-groups", requireAuth, requirePermission("objects.create"), async (req,res) => {
  const parsed=z.object({name:z.string().trim().min(2).max(120)}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Укажите название папки"});
  let result;
  try{result=await query("INSERT INTO customer_groups(organization_id,name) VALUES($1,$2) RETURNING id,name",[req.user.organization_id,parsed.data.name]);}
  catch(error){if(error.code==="23505")return res.status(409).json({error:"Папка с таким названием уже существует"});throw error;}
  res.status(201).json({...result.rows[0],customer_count:0});
});
app.patch("/api/customer-groups/:id", requireAuth, requirePermission("customers.edit"), async (req,res) => {
  const parsed=z.object({name:z.string().trim().min(2).max(120)}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Укажите название папки"});
  let result;
  try{result=await query("UPDATE customer_groups SET name=$1,updated_at=now() WHERE id=$2 AND organization_id=$3 AND deleted_at IS NULL RETURNING id,name",[parsed.data.name,req.params.id,req.user.organization_id]);}
  catch(error){if(error.code==="23505")return res.status(409).json({error:"Папка с таким названием уже существует"});throw error;}
  if(!result.rowCount)return res.status(404).json({error:"Папка не найдена"});
  res.json(result.rows[0]);
});
app.delete("/api/customer-groups/:id", requireAuth, requirePermission("customers.edit"), async (req,res) => {
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const group=await client.query("SELECT id,name FROM customer_groups WHERE id=$1 AND organization_id=$2 AND deleted_at IS NULL FOR UPDATE",[req.params.id,req.user.organization_id]);
    if(!group.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Папка не найдена"});}
    await client.query("UPDATE customer_groups SET deleted_at=now(),updated_at=now() WHERE organization_id=$1 AND id=$2",[req.user.organization_id,req.params.id]);
    await client.query("INSERT INTO trash_items(organization_id,entity_type,entity_id,payload,deleted_by,purge_after) VALUES($1,'customer_group',$2,$3,$4,now()+make_interval(days=>COALESCE((SELECT trash_retention_days FROM organization_settings WHERE organization_id=$1),90)))",
      [req.user.organization_id,req.params.id,JSON.stringify({name:group.rows[0].name}),req.user.id]);
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'trash.item_deleted','customer_group',$3,$4)",
      [req.user.organization_id,req.user.id,req.params.id,JSON.stringify({name:group.rows[0].name})]);
    await client.query("COMMIT");
    res.json({success:true,trashed:true});
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});

app.get("/api/customers", requireAuth, requirePermission("objects.view"), async (req,res) => {
  const result=await query(
    `SELECT c.id,c.name,c.legal_name,c.inn,c.phone,c.email,c.address,c.notes,c.group_id,cg.name AS group_name,c.created_at,
       (SELECT count(*)::int FROM objects o
        WHERE o.organization_id=c.organization_id AND o.customer_id=c.id AND o.is_archived=false
          AND ($2='admin' OR serviceflow_can_access_object($1,$3,o.id))) AS objects_count,
       COALESCE((
         SELECT jsonb_agg(jsonb_build_object('id',cc.id,'full_name',cc.full_name,'position',cc.position,'phone',cc.phone,'email',cc.email,'notes',cc.notes,'is_active',cc.is_active) ORDER BY cc.full_name)
         FROM customer_contacts cc WHERE cc.organization_id=c.organization_id AND cc.customer_id=c.id
       ), '[]'::jsonb) AS contacts,
       COALESCE((
         SELECT jsonb_agg(jsonb_build_object('id',d.id,'name',d.name) ORDER BY d.name)
         FROM customer_departments d WHERE d.organization_id=c.organization_id AND d.customer_id=c.id
       ), '[]'::jsonb) AS departments,
       COALESCE((
         SELECT jsonb_agg(jsonb_build_object('id',o.id,'name',o.name,'address',o.address,'department_name',d.name,'responsibles',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',cc.id,'full_name',cc.full_name,'phone',cc.phone) ORDER BY cc.full_name) FROM object_responsibles r JOIN customer_contacts cc ON cc.id=r.contact_id AND cc.organization_id=r.organization_id WHERE r.organization_id=o.organization_id AND r.object_id=o.id),'[]'::jsonb)) ORDER BY d.name NULLS FIRST,o.name)
         FROM objects o LEFT JOIN customer_departments d ON d.id=o.department_id AND d.organization_id=o.organization_id
         WHERE o.organization_id=c.organization_id AND o.customer_id=c.id AND o.is_archived=false
           AND ($2='admin' OR serviceflow_can_access_object($1,$3,o.id))
       ), '[]'::jsonb) AS objects
     FROM customers c LEFT JOIN customer_groups cg ON cg.id=c.group_id AND cg.organization_id=c.organization_id AND cg.deleted_at IS NULL
     WHERE c.organization_id=$1 AND c.is_archived=false AND c.deleted_at IS NULL
       AND (
         $2='admin'
         OR EXISTS (
           SELECT 1 FROM objects o
           WHERE o.organization_id=c.organization_id AND o.customer_id=c.id AND o.is_archived=false
             AND serviceflow_can_access_object($1,$3,o.id)
         )
         OR NOT EXISTS (
           SELECT 1 FROM objects o
           WHERE o.organization_id=c.organization_id AND o.customer_id=c.id AND o.is_archived=false
         )
       )
     ORDER BY c.name LIMIT 500`,
    [req.user.organization_id,req.user.role,req.user.id]
  );
  res.json({items:result.rows});
});

app.post("/api/customers", requireAuth, requirePermission("objects.create"), async (req,res) => {
  const parsed=z.object({name:z.string().trim().min(2).max(180),legalName:z.string().trim().max(240).optional(),inn:z.string().trim().max(20).optional(),phone:z.string().trim().max(50).optional(),email:z.string().trim().email().max(254).optional().or(z.literal("")),address:z.string().trim().max(500).optional(),notes:z.string().max(10000).optional(),groupId:z.string().uuid().nullable().optional()}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Проверьте данные заказчика"});
  const v=parsed.data;
  if(v.groupId){const group=await query("SELECT id FROM customer_groups WHERE id=$1 AND organization_id=$2 AND deleted_at IS NULL",[v.groupId,req.user.organization_id]);if(!group.rowCount)return res.status(400).json({error:"Папка не найдена"});}
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    const result=await client.query("INSERT INTO customers(organization_id,name,legal_name,inn,phone,email,address,notes,group_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,name,legal_name,inn,phone,email,address,notes,group_id,created_at",[req.user.organization_id,v.name,v.legalName||null,v.inn||null,v.phone||null,v.email||null,v.address||null,v.notes||null,v.groupId||null]);
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'customer.created','customer',$3,$4)",
      [req.user.organization_id,req.user.id,result.rows[0].id,JSON.stringify({name:result.rows[0].name})]);
    await client.query("COMMIT");
    res.status(201).json({...result.rows[0],contacts:[],objects:[]});
  } catch(error) {
    await client.query("ROLLBACK").catch(()=>{});
    if(error.code==="23505")return res.status(409).json({error:"Заказчик с таким ИНН уже существует"});
    throw error;
  } finally {client.release();}
});


app.patch("/api/customers/:id", requireAuth, requirePermission("customers.edit"), async (req,res) => {
  const parsed=z.object({
    name:z.string().trim().min(2).max(180),
    legalName:z.string().trim().max(240).optional(),
    inn:z.string().trim().max(20).optional(),
    phone:z.string().trim().max(50).optional(),
    email:z.string().trim().email().max(254).optional().or(z.literal("")),
    address:z.string().trim().max(500).optional(),
    notes:z.string().max(10000).optional(),
    groupId:z.string().uuid().nullable().optional()
  }).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Проверьте данные заказчика"});
  const v=parsed.data;
  if(v.groupId){const group=await query("SELECT id FROM customer_groups WHERE id=$1 AND organization_id=$2 AND deleted_at IS NULL",[v.groupId,req.user.organization_id]);if(!group.rowCount)return res.status(400).json({error:"Папка не найдена"});}
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const result=await client.query(
      `UPDATE customers SET name=$1,legal_name=$2,inn=$3,phone=$4,email=$5,address=$6,notes=$7,group_id=CASE WHEN $8::boolean THEN $9::uuid ELSE group_id END,updated_at=now()
       WHERE id=$10 AND organization_id=$11 AND is_archived=false
         AND (
           $12='admin'
           OR EXISTS (
             SELECT 1 FROM objects o
             WHERE o.organization_id=customers.organization_id AND o.customer_id=customers.id AND o.is_archived=false
               AND serviceflow_can_access_object($11,$13,o.id)
           )
           OR NOT EXISTS (
             SELECT 1 FROM objects o
             WHERE o.organization_id=customers.organization_id AND o.customer_id=customers.id AND o.is_archived=false
           )
         )
       RETURNING id,name,legal_name,inn,phone,email,address,notes,group_id,created_at,updated_at`,
      [v.name,v.legalName||null,v.inn||null,v.phone||null,v.email||null,v.address||null,v.notes||null,v.groupId!==undefined,v.groupId||null,req.params.id,req.user.organization_id,req.user.role,req.user.id]
    );
    if(!result.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Заказчик не найден"});}
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'customer.updated','customer',$3,$4)",
      [req.user.organization_id,req.user.id,req.params.id,JSON.stringify({name:v.name})]);
    await client.query("COMMIT");
    res.json(result.rows[0]);
  }catch(error){
    await client.query("ROLLBACK").catch(()=>{});
    if(error.code==="23505")return res.status(409).json({error:"Заказчик с таким ИНН уже существует"});
    throw error;
  }finally{client.release();}
});

app.post("/api/customers/:id/contacts", requireAuth, requirePermission("objects.create"), async (req,res) => {
  const parsed=z.object({fullName:z.string().trim().min(2).max(120),position:z.string().trim().max(120).optional(),phone:z.string().trim().max(50).optional(),email:z.string().trim().email().max(254).optional().or(z.literal("")),notes:z.string().max(2000).optional()}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Проверьте данные ответственного"});
  const v=parsed.data;
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const customer=await client.query(
      `SELECT c.id FROM customers c
       WHERE c.id=$1 AND c.organization_id=$2 AND c.is_archived=false AND c.deleted_at IS NULL
         AND (
           $3='admin'
           OR EXISTS (
             SELECT 1 FROM objects o
             WHERE o.organization_id=c.organization_id AND o.customer_id=c.id AND o.is_archived=false
               AND serviceflow_can_access_object($2,$4,o.id)
           )
           OR NOT EXISTS (
             SELECT 1 FROM objects o
             WHERE o.organization_id=c.organization_id AND o.customer_id=c.id AND o.is_archived=false
           )
         ) FOR UPDATE`,
      [req.params.id,req.user.organization_id,req.user.role,req.user.id]
    );
    if(!customer.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Заказчик не найден"});}
    const result=await client.query("INSERT INTO customer_contacts(organization_id,customer_id,full_name,position,phone,email,notes) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,full_name,position,phone,email,notes,is_active,created_at",[req.user.organization_id,req.params.id,v.fullName,v.position||null,v.phone||null,v.email||null,v.notes||null]);
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'customer.contact_created','customer',$3,$4)",
      [req.user.organization_id,req.user.id,req.params.id,JSON.stringify({contactId:result.rows[0].id})]);
    await client.query("COMMIT");
    res.status(201).json(result.rows[0]);
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});


app.get("/api/objects/:id/public-link",requireAuth,requirePermission("objects.edit"),async(req,res)=>{
  const settings=await query("SELECT qr_beta_enabled FROM organization_settings WHERE organization_id=$1",[req.user.organization_id]);
  if(settings.rows[0]?.qr_beta_enabled!==true)return res.status(409).json({error:"Сначала включите QR beta в настройках"});
  const result=await query("SELECT id,public_request_token FROM objects WHERE id=$1 AND organization_id=$2 AND is_archived=false AND deleted_at IS NULL AND ($3='admin' OR serviceflow_can_access_object($2,$4,id))",
    [req.params.id,req.user.organization_id,req.user.role,req.user.id]);
  if(!result.rowCount)return res.status(404).json({error:"Объект не найден"});
  res.json({token:result.rows[0].public_request_token||null});
});
app.post("/api/objects/:id/public-link",requireAuth,requirePermission("objects.edit"),async(req,res)=>{
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const settings=await client.query("SELECT qr_beta_enabled FROM organization_settings WHERE organization_id=$1 FOR UPDATE",[req.user.organization_id]);
    if(settings.rows[0]?.qr_beta_enabled!==true){await client.query("ROLLBACK");return res.status(409).json({error:"Сначала включите QR beta в настройках"});}
    const object=await client.query("SELECT id,public_request_token FROM objects WHERE id=$1 AND organization_id=$2 AND is_archived=false AND deleted_at IS NULL AND ($3='admin' OR serviceflow_can_access_object($2,$4,id)) FOR UPDATE",
      [req.params.id,req.user.organization_id,req.user.role,req.user.id]);
    if(!object.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Объект не найден"});}
    const token=object.rows[0].public_request_token||newPublicRequestToken();
    if(!object.rows[0].public_request_token)await client.query("UPDATE objects SET public_request_token=$1,updated_at=now() WHERE id=$2 AND organization_id=$3",[token,req.params.id,req.user.organization_id]);
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'object.public_link_created','object',$3,$4)",
      [req.user.organization_id,req.user.id,req.params.id,JSON.stringify({created:!object.rows[0].public_request_token})]);
    await client.query("COMMIT");
    res.status(201).json({token});
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});
app.post("/api/objects/:id/public-link/rotate",requireAuth,requirePermission("objects.edit"),async(req,res)=>{
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const settings=await client.query("SELECT qr_beta_enabled FROM organization_settings WHERE organization_id=$1 FOR UPDATE",[req.user.organization_id]);
    if(settings.rows[0]?.qr_beta_enabled!==true){await client.query("ROLLBACK");return res.status(409).json({error:"Сначала включите QR beta в настройках"});}
    const object=await client.query("SELECT id FROM objects WHERE id=$1 AND organization_id=$2 AND is_archived=false AND deleted_at IS NULL AND ($3='admin' OR serviceflow_can_access_object($2,$4,id)) FOR UPDATE",
      [req.params.id,req.user.organization_id,req.user.role,req.user.id]);
    if(!object.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Объект не найден"});}
    const token=newPublicRequestToken();
    await client.query("UPDATE objects SET public_request_token=$1,updated_at=now() WHERE id=$2 AND organization_id=$3",[token,req.params.id,req.user.organization_id]);
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'object.public_link_rotated','object',$3,'{}'::jsonb)",
      [req.user.organization_id,req.user.id,req.params.id]);
    await client.query("COMMIT");
    res.json({token});
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});
app.delete("/api/objects/:id/public-link",requireAuth,requirePermission("objects.edit"),async(req,res)=>{
  const result=await query("UPDATE objects SET public_request_token=NULL,updated_at=now() WHERE id=$1 AND organization_id=$2 AND is_archived=false AND ($3='admin' OR serviceflow_can_access_object($2,$4,id)) RETURNING id",
    [req.params.id,req.user.organization_id,req.user.role,req.user.id]);
  if(!result.rowCount)return res.status(404).json({error:"Объект не найден"});
  await query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'object.public_link_revoked','object',$3,'{}'::jsonb)",
    [req.user.organization_id,req.user.id,req.params.id]);
  res.json({revoked:true});
});

app.get("/api/objects", requireAuth, requirePermission("objects.view"), async (req,res) => {
  const result=await query(
    `SELECT o.id,o.name,o.address,o.contact_name,o.contact_phone,o.notes,o.customer_id,c.name AS customer_name,d.name AS department_name,o.created_at,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('id',cc.id,'full_name',cc.full_name,'phone',cc.phone) ORDER BY cc.full_name) FROM object_responsibles r JOIN customer_contacts cc ON cc.id=r.contact_id AND cc.organization_id=r.organization_id WHERE r.organization_id=o.organization_id AND r.object_id=o.id AND cc.is_active=true),'[]'::jsonb) AS responsibles
     FROM objects o LEFT JOIN customers c ON c.id=o.customer_id AND c.organization_id=o.organization_id
     LEFT JOIN customer_departments d ON d.id=o.department_id AND d.organization_id=o.organization_id
     WHERE o.organization_id=$1 AND o.is_archived=false
       AND ($2='admin' OR serviceflow_can_access_object($1,$3,o.id))
     ORDER BY o.name LIMIT 500`,
    [req.user.organization_id,req.user.role,req.user.id]
  );
  res.json({items:result.rows});
});

app.get("/api/objects/:id", requireAuth, requireTicketWorkspace, requirePermission("objects.view"), async (req,res) => {
  const result=await query(
    `SELECT o.id,o.name,o.address,o.contact_name,o.contact_phone,o.notes,o.public_description,o.customer_id,c.name AS customer_name,d.name AS department_name,o.created_at,o.updated_at,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('id',cc.id,'full_name',cc.full_name,'position',cc.position,'phone',cc.phone,'email',cc.email) ORDER BY cc.full_name)
         FROM object_responsibles r JOIN customer_contacts cc ON cc.id=r.contact_id AND cc.organization_id=r.organization_id
         WHERE r.organization_id=o.organization_id AND r.object_id=o.id), '[]'::jsonb) AS responsibles
     FROM objects o LEFT JOIN customers c ON c.id=o.customer_id AND c.organization_id=o.organization_id
     LEFT JOIN customer_departments d ON d.id=o.department_id AND d.organization_id=o.organization_id
     WHERE o.id=$1 AND o.organization_id=$2 AND o.is_archived=false
       AND ($3='admin' OR serviceflow_can_access_object($2,$4,o.id))`,
    [req.params.id,req.user.organization_id,req.user.role,req.user.id]
  );
  if(!result.rowCount)return res.status(404).json({error:"Объект не найден"});
  const tickets=await query(
    `SELECT id,number,title,status,priority,planned_at,deadline_at,created_at
     FROM tickets WHERE organization_id=$1 AND object_id=$2 AND workspace=$5
       AND (
         $4::boolean OR assignee_id=$3 OR created_by=$3
         OR (status='new' AND assignee_id IS NULL AND (
           department_folder_id IS NULL
           OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=tickets.organization_id AND fm.folder_id=tickets.department_folder_id AND fm.user_id=$3)
           OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=tickets.organization_id AND f.id=tickets.department_folder_id AND f.manager_id=$3)
         ))
         OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=tickets.organization_id AND fm.folder_id=tickets.department_folder_id AND fm.user_id=$3)
         OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=tickets.organization_id AND f.id=tickets.department_folder_id AND f.manager_id=$3)
       )
     ORDER BY created_at DESC LIMIT 100`,
    [req.user.organization_id,req.params.id,req.user.id,hasTeamTicketAccess(req.user),req.ticketWorkspace]
  );
    const staffAssignments=await query(
    `SELECT a.id,a.user_id,u.full_name,a.started_on,a.ended_on,a.assigned_at,a.ended_at,
       a.assigned_by,assigner.full_name AS assigned_by_name,a.ended_by,ender.full_name AS ended_by_name
     FROM object_staff_assignments a JOIN users u ON u.id=a.user_id
     LEFT JOIN users assigner ON assigner.id=a.assigned_by
     LEFT JOIN users ender ON ender.id=a.ended_by
     WHERE a.organization_id=$1 AND a.object_id=$2
     ORDER BY a.started_on DESC,a.assigned_at DESC`,
    [req.user.organization_id,req.params.id]
  );
  res.json({...result.rows[0],tickets:tickets.rows,staffAssignments:staffAssignments.rows});
});

app.get("/api/maintenance/plans",requireAuth,requireModule("maintenance"),requirePermission("maintenance.view"),async(req,res)=>{
  const result=await query(
    `SELECT p.id,p.object_id,p.title,p.description,p.interval_days,p.next_due_at,p.assigned_to,p.is_active,p.created_at,p.updated_at,
      o.name AS object_name,o.address AS object_address,u.full_name AS assignee_name,
      (SELECT count(*)::int FROM maintenance_visits v WHERE v.plan_id=p.id) AS visits_count
     FROM maintenance_plans p
     JOIN objects o ON o.id=p.object_id AND o.organization_id=p.organization_id
     LEFT JOIN users u ON u.id=p.assigned_to
     WHERE p.organization_id=$1 AND o.is_archived=false
       AND ($2='admin' OR serviceflow_can_access_object($1,$3,p.object_id))
       AND ($4::boolean OR p.assigned_to IS NULL OR p.assigned_to=$3)
     ORDER BY p.next_due_at,p.created_at DESC LIMIT 500`,
    [req.user.organization_id,req.user.role,req.user.id,req.user.role==='admin'||req.user.permissions?.['maintenance.manage']===true]
  );
  res.json({items:result.rows});
});

app.post("/api/maintenance/plans",requireAuth,requireModule("maintenance"),requirePermission("maintenance.manage"),async(req,res)=>{
  const parsed=z.object({
    objectId:z.string().uuid(),title:z.string().trim().min(2).max(180),description:z.string().max(5000).optional().default(""),
    intervalDays:z.number().int().min(1).max(3650),nextDueAt:z.string().refine(isValidDateInput),
    assignedTo:z.string().uuid().nullable().optional()
  }).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Проверьте параметры регламентного обслуживания"});
  const v=parsed.data,client=await pool.connect();
  try{
    await client.query("BEGIN");
    const object=await client.query(
      "SELECT id FROM objects WHERE id=$1 AND organization_id=$2 AND is_archived=false AND ($3='admin' OR serviceflow_can_access_object($2,$4,id)) FOR UPDATE",
      [v.objectId,req.user.organization_id,req.user.role,req.user.id]
    );
    if(!object.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Объект не найден"});}
    if(v.assignedTo){
      const member=await client.query("SELECT 1 FROM memberships WHERE organization_id=$1 AND user_id=$2 AND is_active=true FOR UPDATE",[req.user.organization_id,v.assignedTo]);
      if(!member.rowCount){await client.query("ROLLBACK");return res.status(400).json({error:"Ответственный не состоит в организации"});}
      const scope=await client.query("SELECT serviceflow_can_access_object($1,$2,$3) AS allowed",[req.user.organization_id,v.assignedTo,v.objectId]);
      if(!scope.rows[0].allowed){await client.query("ROLLBACK");return res.status(400).json({error:"У ответственного нет доступа к выбранному объекту"});}
    }
    const result=await client.query(
      "INSERT INTO maintenance_plans(organization_id,object_id,title,description,interval_days,next_due_at,assigned_to,created_by) VALUES($1,$2,$3,$4,$5,$6::date,$7,$8) RETURNING *",
      [req.user.organization_id,v.objectId,v.title,v.description,v.intervalDays,v.nextDueAt,v.assignedTo||null,req.user.id]
    );
    if(v.assignedTo)await client.query("INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) VALUES($1,$2,'Назначено плановое обслуживание',$3,'maintenance_plan',$4)",
      [req.user.organization_id,v.assignedTo,v.title,result.rows[0].id]);
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'maintenance.plan_created','object',$3,$4)",
      [req.user.organization_id,req.user.id,v.objectId,JSON.stringify({planId:result.rows[0].id,title:v.title,nextDueAt:v.nextDueAt})]);
    await client.query("COMMIT");
    res.status(201).json(result.rows[0]);
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});

app.patch("/api/maintenance/plans/:id",requireAuth,requireModule("maintenance"),requirePermission("maintenance.manage"),async(req,res)=>{
  const parsed=z.object({
    title:z.string().trim().min(2).max(180).optional(),description:z.string().max(5000).optional(),
    intervalDays:z.number().int().min(1).max(3650).optional(),nextDueAt:z.string().refine(isValidDateInput).optional(),
    assignedTo:z.string().uuid().nullable().optional(),isActive:z.boolean().optional()
  }).strict().safeParse(req.body);
  if(!parsed.success||!Object.keys(parsed.data||{}).length)return res.status(400).json({error:"Нет корректных изменений"});
  const v=parsed.data,client=await pool.connect();
  try{
    await client.query("BEGIN");
    const current=await client.query(
      "SELECT p.* FROM maintenance_plans p WHERE p.id=$1 AND p.organization_id=$2 AND ($3='admin' OR serviceflow_can_access_object($2,$4,p.object_id)) FOR UPDATE",
      [req.params.id,req.user.organization_id,req.user.role,req.user.id]
    );
    if(!current.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"План обслуживания не найден"});}
    if(v.assignedTo){
      const member=await client.query("SELECT 1 FROM memberships WHERE organization_id=$1 AND user_id=$2 AND is_active=true",[req.user.organization_id,v.assignedTo]);
      if(!member.rowCount){await client.query("ROLLBACK");return res.status(400).json({error:"Ответственный не состоит в организации"});}
      const scope=await client.query("SELECT serviceflow_can_access_object($1,$2,$3) AS allowed",[req.user.organization_id,v.assignedTo,current.rows[0].object_id]);
      if(!scope.rows[0].allowed){await client.query("ROLLBACK");return res.status(400).json({error:"У ответственного нет доступа к выбранному объекту"});}
    }
    const updated=await client.query(
      "UPDATE maintenance_plans SET title=COALESCE($3,title),description=COALESCE($4,description),interval_days=COALESCE($5,interval_days),next_due_at=COALESCE($6::date,next_due_at),assigned_to=CASE WHEN $7 THEN $8::uuid ELSE assigned_to END,is_active=COALESCE($9,is_active),updated_at=now() WHERE id=$1 AND organization_id=$2 RETURNING *",
      [req.params.id,req.user.organization_id,v.title??null,v.description??null,v.intervalDays??null,v.nextDueAt??null,Object.hasOwn(v,"assignedTo"),v.assignedTo??null,v.isActive??null]
    );
    if(Object.hasOwn(v,"assignedTo")&&v.assignedTo&&v.assignedTo!==current.rows[0].assigned_to){
      await client.query("INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) VALUES($1,$2,'Назначено плановое обслуживание',$3,'maintenance_plan',$4)",[req.user.organization_id,v.assignedTo,updated.rows[0].title,req.params.id]);
    }
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'maintenance.plan_updated','object',$3,$4)",[req.user.organization_id,req.user.id,current.rows[0].object_id,JSON.stringify({planId:req.params.id,changedFields:Object.keys(v)})]);
    await client.query("COMMIT");
    res.json(updated.rows[0]);
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});

app.post("/api/maintenance/plans/:id/complete",requireAuth,requireModule("maintenance"),requirePermission("maintenance.complete"),async(req,res)=>{
  const parsed=z.object({performedAt:z.string().datetime().optional(),findings:z.string().max(10000).optional().default(""),workDone:z.string().trim().min(1).max(10000),nextDueAt:z.string().refine(isValidDateInput).optional()}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Укажите выполненные работы"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const plan=await client.query(
      "SELECT * FROM maintenance_plans WHERE id=$1 AND organization_id=$2 AND is_active=true AND ($3='admin' OR serviceflow_can_access_object($2,$4,object_id)) FOR UPDATE",
      [req.params.id,req.user.organization_id,req.user.role,req.user.id]
    );
    if(!plan.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Активный план обслуживания не найден"});}
    const p=plan.rows[0];
    if(req.user.role!=="admin"&&req.user.permissions?.["maintenance.manage"]!==true&&p.assigned_to&&p.assigned_to!==req.user.id){await client.query("ROLLBACK");return res.status(403).json({error:"Это обслуживание назначено другому сотруднику"});}
    const performedAt=parsed.data.performedAt||new Date().toISOString();
    const visit=await client.query(
      `INSERT INTO maintenance_visits(organization_id,plan_id,object_id,performed_by,performed_at,findings,work_done,next_due_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,COALESCE($8::date,$5::timestamptz::date+$9::int)) RETURNING *`,
      [req.user.organization_id,p.id,p.object_id,req.user.id,performedAt,parsed.data.findings,parsed.data.workDone,parsed.data.nextDueAt||null,p.interval_days]
    );
    await client.query("UPDATE maintenance_plans SET next_due_at=$2,updated_at=now() WHERE id=$1",[p.id,visit.rows[0].next_due_at]);
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'maintenance.visit_completed','object',$3,$4)",
      [req.user.organization_id,req.user.id,p.object_id,JSON.stringify({planId:p.id,visitId:visit.rows[0].id,title:p.title,nextDueAt:visit.rows[0].next_due_at})]);
    await client.query("COMMIT");
    res.status(201).json({visit:visit.rows[0],nextDueAt:visit.rows[0].next_due_at});
  }catch(error){await client.query("ROLLBACK");throw error;}
  finally{client.release();}
});

app.get("/api/maintenance/plans/:id/visits",requireAuth,requireModule("maintenance"),requirePermission("maintenance.view"),async(req,res)=>{
  const result=await query(
    `SELECT v.id,v.plan_id,v.object_id,v.performed_at,v.findings,v.work_done,v.next_due_at,u.full_name AS performed_by_name
     FROM maintenance_visits v LEFT JOIN users u ON u.id=v.performed_by
     JOIN maintenance_plans p ON p.id=v.plan_id AND p.organization_id=v.organization_id
     WHERE v.plan_id=$1 AND v.organization_id=$2
       AND ($5::boolean OR p.assigned_to IS NULL OR p.assigned_to=$4)
       AND ($3='admin' OR serviceflow_can_access_object($2,$4,v.object_id))
     ORDER BY v.performed_at DESC LIMIT 100`,
    [req.params.id,req.user.organization_id,req.user.role,req.user.id,req.user.role==='admin'||req.user.permissions?.['maintenance.manage']===true]
  );
  res.json({items:result.rows});
});

app.get("/api/objects/:id/activity", requireAuth, requirePermission("objects.view"), async (req,res) => {
  const owns=await query(
    `SELECT o.id FROM objects o WHERE o.id=$1 AND o.organization_id=$2 AND o.is_archived=false
     AND ($3='admin' OR serviceflow_can_access_object($2,$4,o.id))`,
    [req.params.id,req.user.organization_id,req.user.role,req.user.id]
  );
  if(!owns.rowCount) return res.status(404).json({error:"Объект не найден"});
  const result=await query(
    `SELECT id,action,details,created_at,author_name,body,event_type FROM (
       SELECT a.id,a.action,a.details,a.created_at,u.full_name AS author_name,NULL::text AS body,'event'::text AS event_type
       FROM activity_log a LEFT JOIN users u ON u.id=a.actor_id
       WHERE a.organization_id=$1 AND a.entity_type='object' AND a.entity_id=$2 AND a.action<>'object.comment_added'
       UNION ALL
       SELECT c.id,'object.comment' AS action,'{}'::jsonb AS details,c.created_at,u.full_name AS author_name,c.body,'comment'::text AS event_type
       FROM object_comments c LEFT JOIN users u ON u.id=c.author_id
       WHERE c.organization_id=$1 AND c.object_id=$2
         AND COALESCE((SELECT (modules->>'feedback')::boolean FROM organization_settings WHERE organization_id=$1),true)=true
     ) timeline ORDER BY created_at DESC LIMIT 100`,
    [req.user.organization_id,req.params.id]
  );
  res.json({items:result.rows});
});

app.post("/api/objects/:id/comments", requireAuth, requireModule("feedback"), requirePermission("objects.comment"), async (req,res) => {
  const parsed=z.object({body:z.string().trim().min(1).max(10000)}).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Комментарий не должен быть пустым"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const owns=await client.query(
      "SELECT o.id,o.name FROM objects o WHERE o.id=$1 AND o.organization_id=$2 AND o.is_archived=false AND ($3='admin' OR serviceflow_can_access_object($2,$4,o.id)) FOR UPDATE",
      [req.params.id,req.user.organization_id,req.user.role,req.user.id]
    );
    if(!owns.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Объект не найден"});}
    const result=await client.query(
      "INSERT INTO object_comments(organization_id,object_id,author_id,body) VALUES($1,$2,$3,$4) RETURNING id,body,created_at",
      [req.user.organization_id,req.params.id,req.user.id,parsed.data.body]
    );
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'object.comment_added','object',$3,$4)",
      [req.user.organization_id,req.user.id,req.params.id,JSON.stringify({commentId:result.rows[0].id})]);
    await client.query("INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) VALUES($1,NULL,'Комментарий к объекту',$2,'object',$3)",
      [req.user.organization_id,owns.rows[0].name+": "+parsed.data.body.slice(0,180),req.params.id]);
    await client.query("COMMIT");
    res.status(201).json(result.rows[0]);
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});

app.get("/api/objects/:id/documents",requireAuth,requireModule("documents"),requirePermission("documents.view"),requireObjectInOrganization,async(req,res)=>{
  const result=await query(
    `SELECT d.id,d.original_name,d.content_type,d.file_size,d.created_at,u.full_name AS uploaded_by
     FROM object_documents d LEFT JOIN users u ON u.id=d.uploaded_by
     WHERE d.organization_id=$1 AND d.object_id=$2 AND d.deleted_at IS NULL ORDER BY d.created_at DESC LIMIT 100`,
    [req.user.organization_id,req.params.id]
  );
  res.json({items:result.rows});
});

app.get("/api/dashboard/analytics",requireAuth,requireTicketWorkspace,requirePermission("tickets.view"),async(req,res)=>{
  const parsed=z.object({days:z.coerce.number().int().refine(value=>[7,30,90].includes(value))}).safeParse(req.query);
  if(!parsed.success)return res.status(400).json({error:"Выберите период 7, 30 или 90 дней"});
  const result=await query(
    `WITH visible_tickets AS (
       SELECT t.id,t.status,t.created_at,t.deadline_at,t.assignee_id,t.object_id,t.organization_id
       FROM tickets t
       WHERE t.organization_id=$1 AND t.workspace=$6
         AND (
           $4::boolean OR t.assignee_id=$2 OR t.created_by=$2
           OR (t.status='new' AND t.assignee_id IS NULL AND (
             t.department_folder_id IS NULL
             OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=t.organization_id AND fm.folder_id=t.department_folder_id AND fm.user_id=$2)
             OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=t.organization_id AND f.id=t.department_folder_id AND f.manager_id=$2)
           ))
           OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=t.organization_id AND fm.folder_id=t.department_folder_id AND fm.user_id=$2)
           OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=t.organization_id AND f.id=t.department_folder_id AND f.manager_id=$2)
         )
         AND ($3='admin' OR t.object_id IS NULL OR serviceflow_can_access_object($1,$2,t.object_id))
     ), bounds AS (
       SELECT date_trunc('day',now()) - (($5::int-1)*interval '1 day') AS date_from,
              date_trunc('day',now()) AS date_to
     )
     SELECT
       (SELECT count(*)::int FROM visible_tickets) AS total,
       (SELECT count(*)::int FROM visible_tickets WHERE status IN ('accepted','in_progress','waiting_equipment')) AS active,
       (SELECT count(*)::int FROM visible_tickets WHERE status='completed') AS completed,
       (SELECT count(*)::int FROM visible_tickets WHERE deadline_at<now() AND status NOT IN ('completed','cancelled')) AS overdue,
       (SELECT count(*)::int FROM visible_tickets t,bounds b WHERE t.created_at>=b.date_from AND t.created_at<b.date_to+interval '1 day') AS created_in_period,
       (SELECT count(DISTINCT a.entity_id)::int
        FROM activity_log a JOIN visible_tickets t ON t.id=a.entity_id
        WHERE a.organization_id=$1 AND a.entity_type='ticket'
          AND a.action IN ('ticket.status_changed','ticket.employee_status_changed')
          AND COALESCE(a.details->>'toStatus',a.details->>'to')='completed'
          AND a.created_at >= (SELECT date_from FROM bounds)
          AND a.created_at < (SELECT date_to FROM bounds)+interval '1 day') AS completed_in_period,
       (SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'date',to_char(day,'YYYY-MM-DD'),'created',created_count,'completed',completed_count
        ) ORDER BY day),'[]'::jsonb)
        FROM (
          SELECT series.day,
            (SELECT count(*)::int FROM visible_tickets t WHERE t.created_at>=series.day AND t.created_at<series.day+interval '1 day') AS created_count,
            (SELECT count(DISTINCT a.entity_id)::int
             FROM activity_log a JOIN visible_tickets t ON t.id=a.entity_id
             WHERE a.organization_id=$1 AND a.entity_type='ticket'
               AND a.action IN ('ticket.status_changed','ticket.employee_status_changed')
               AND COALESCE(a.details->>'toStatus',a.details->>'to')='completed'
               AND a.created_at>=series.day AND a.created_at<series.day+interval '1 day') AS completed_count
          FROM bounds CROSS JOIN LATERAL generate_series(bounds.date_from,bounds.date_to,interval '1 day') AS series(day)
        ) daily) AS daily,
       (SELECT COALESCE(jsonb_agg(jsonb_build_object('status',s.status,'count',COALESCE(c.amount,0)) ORDER BY s.position),'[]'::jsonb)
        FROM (VALUES ('new',1),('accepted',2),('in_progress',3),('waiting_equipment',4),('completed',5),('cancelled',6)) AS s(status,position)
        LEFT JOIN (SELECT status,count(*)::int AS amount FROM visible_tickets GROUP BY status) c ON c.status=s.status) AS statuses,
       (SELECT COALESCE(jsonb_agg(jsonb_build_object('name',name,'count',amount) ORDER BY amount DESC),'[]'::jsonb)
        FROM (
          SELECT COALESCE(o.name,'Без объекта') AS name,count(*)::int AS amount
          FROM visible_tickets t CROSS JOIN bounds b
          LEFT JOIN objects o ON o.id=t.object_id AND o.organization_id=t.organization_id
          WHERE t.created_at>=b.date_from AND t.created_at<b.date_to+interval '1 day'
          GROUP BY COALESCE(o.name,'Без объекта')
          ORDER BY amount DESC,name
          LIMIT 5
        ) top_objects) AS top_objects,
       (SELECT date_from::date FROM bounds) AS from_date,
       (SELECT date_to::date FROM bounds) AS to_date`,
    [req.user.organization_id,req.user.id,req.user.role,hasTeamTicketAccess(req.user),parsed.data.days,req.ticketWorkspace]
  );
  res.json(result.rows[0]);
});

app.get("/api/reports/summary",requireAuth,requireTicketWorkspace,requireModule("reports"),requirePermission("tickets.view"),async(req,res)=>{
  const parsed=z.object({
    from:z.string().refine(isValidDateInput).optional(),
    to:z.string().refine(isValidDateInput).optional()
  }).safeParse(req.query);
  if(!parsed.success)return res.status(400).json({error:"Некорректный период отчёта"});
  const from=parsed.data.from||formatLocalDateInput(new Date(new Date().getFullYear(),new Date().getMonth(),1));
  const to=parsed.data.to||formatLocalDateInput();
  if(from>to)return res.status(400).json({error:"Начало периода не может быть позже окончания"});
  const result=await query(
    `WITH created AS (
       SELECT * FROM tickets WHERE organization_id=$1 AND workspace=$7 AND created_at >= $2::date AND created_at < $3::date + interval '1 day'
         AND (
           $6::boolean OR assignee_id=$5 OR created_by=$5
           OR (status='new' AND assignee_id IS NULL AND (
             department_folder_id IS NULL
             OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=tickets.organization_id AND fm.folder_id=tickets.department_folder_id AND fm.user_id=$5)
             OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=tickets.organization_id AND f.id=tickets.department_folder_id AND f.manager_id=$5)
           ))
           OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=tickets.organization_id AND fm.folder_id=tickets.department_folder_id AND fm.user_id=$5)
           OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=tickets.organization_id AND f.id=tickets.department_folder_id AND f.manager_id=$5)
         )
         AND ($4='admin' OR object_id IS NULL OR serviceflow_can_access_object($1,$5,object_id))
     )
     SELECT
       (SELECT count(*)::int FROM created) AS total,
       (SELECT count(*)::int FROM created WHERE status='new') AS new,
       (SELECT count(*)::int FROM created WHERE status='accepted') AS accepted,
       (SELECT count(*)::int FROM created WHERE status='in_progress') AS in_progress,
       (SELECT count(*)::int FROM created WHERE status='waiting_equipment') AS waiting_equipment,
       (SELECT count(*)::int FROM created WHERE status='completed') AS completed,
       (SELECT count(DISTINCT a.entity_id)::int
        FROM activity_log a
        JOIN tickets t ON t.id=a.entity_id AND t.organization_id=a.organization_id
        WHERE a.organization_id=$1 AND a.entity_type='ticket'
          AND a.action IN ('ticket.status_changed','ticket.employee_status_changed')
          AND COALESCE(a.details->>'toStatus',a.details->>'to')='completed'
          AND t.workspace=$7
          AND a.created_at >= $2::date
          AND a.created_at < $3::date + interval '1 day'
          AND ($6::boolean OR t.assignee_id=$5)
          AND ($4='admin' OR t.object_id IS NULL OR serviceflow_can_access_object($1,$5,t.object_id))) AS completed_in_period,
       (SELECT count(*)::int FROM created WHERE status='cancelled') AS cancelled,
       (SELECT count(*)::int FROM created WHERE deadline_at<now() AND status NOT IN ('completed','cancelled')) AS overdue,
       (SELECT count(*)::int FROM created WHERE planned_at>=date_trunc('day',now()) AND planned_at<date_trunc('day',now())+interval '1 day') AS planned_today,
       (SELECT COALESCE(jsonb_agg(jsonb_build_object('reason',reason,'count',amount) ORDER BY amount DESC),'[]'::jsonb)
        FROM (SELECT COALESCE(NULLIF(btrim(non_completion_reason),''),'Причина не указана') AS reason,count(*)::int AS amount
              FROM created WHERE status='cancelled' GROUP BY 1) reasons) AS non_completion_reasons`,
    [req.user.organization_id,from,to,req.user.role,req.user.id,hasTeamTicketAccess(req.user),req.ticketWorkspace]
  );
  res.json({...result.rows[0],from,to});
});

app.get("/api/feedback",requireAuth,requireTicketWorkspace,requireModule("feedback"),async(req,res)=>{
  const canTickets=req.user.role==="admin"||req.user.permissions?.["tickets.view"]===true;
  const canObjects=req.user.role==="admin"||req.user.permissions?.["objects.view"]===true;
  if(!canTickets&&!canObjects)return res.status(403).json({error:"Недостаточно прав"});
  const items=[];
  if(canTickets){
    const tickets=await query(
      `SELECT c.id,c.body,c.created_at,u.full_name AS author_name,'ticket' AS entity_type,t.id AS entity_id,
        ('Заявка #'||t.number||' · '||t.title) AS subject,o.name AS object_name
       FROM ticket_comments c JOIN tickets t ON t.id=c.ticket_id AND t.organization_id=c.organization_id
       LEFT JOIN objects o ON o.id=t.object_id AND o.organization_id=t.organization_id
       LEFT JOIN users u ON u.id=c.author_id WHERE c.organization_id=$1 AND t.workspace=$5
         AND (
           $4::boolean OR t.assignee_id=$2 OR t.created_by=$2
           OR (t.status='new' AND t.assignee_id IS NULL AND (
             t.department_folder_id IS NULL
             OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=t.organization_id AND fm.folder_id=t.department_folder_id AND fm.user_id=$2)
             OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=t.organization_id AND f.id=t.department_folder_id AND f.manager_id=$2)
           ))
           OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=t.organization_id AND fm.folder_id=t.department_folder_id AND fm.user_id=$2)
           OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=t.organization_id AND f.id=t.department_folder_id AND f.manager_id=$2)
         )
         AND ($3='admin' OR t.object_id IS NULL
           OR serviceflow_can_access_object($1,$2,t.object_id))`,
      [req.user.organization_id,req.user.id,req.user.role,hasTeamTicketAccess(req.user),req.ticketWorkspace]
    );
    items.push(...tickets.rows);
  }
  if(canObjects){
    const objects=await query(
      `SELECT c.id,c.body,c.created_at,u.full_name AS author_name,'object' AS entity_type,o.id AS entity_id,
        ('Объект · '||o.name) AS subject,o.name AS object_name
       FROM object_comments c JOIN objects o ON o.id=c.object_id AND o.organization_id=c.organization_id
       LEFT JOIN users u ON u.id=c.author_id WHERE c.organization_id=$1 AND o.is_archived=false
         AND ($2='admin' OR serviceflow_can_access_object($1,$3,o.id))`,
      [req.user.organization_id,req.user.role,req.user.id]
    );
    items.push(...objects.rows);
  }
  items.sort((a,b)=>new Date(b.created_at).getTime()-new Date(a.created_at).getTime());
  res.json({items:items.slice(0,300)});
});

app.get("/api/documents",requireAuth,requireModule("documents"),requirePermission("documents.view"),async(req,res)=>{
  const result=await query(
    `SELECT d.id,d.object_id,d.original_name,d.content_type,d.file_size,d.created_at,u.full_name AS uploaded_by,o.name AS object_name
     FROM object_documents d JOIN objects o ON o.id=d.object_id AND o.organization_id=d.organization_id
     LEFT JOIN users u ON u.id=d.uploaded_by
     WHERE d.organization_id=$1 AND d.deleted_at IS NULL AND o.is_archived=false
       AND ($2='admin' OR serviceflow_can_access_object($1,$3,o.id))
     ORDER BY d.created_at DESC LIMIT 500`,
    [req.user.organization_id,req.user.role,req.user.id]
  );
  res.json({items:result.rows});
});

app.post("/api/objects/:id/documents",requireAuth,requireModule("documents"),requirePermission("documents.upload"),requireObjectInOrganization,(req,res,next)=>{
  objectDocumentUpload.single("file")(req,res,async err=>{
    if(err)return next(err);
    if(!req.file)return res.status(400).json({error:"Выберите файл"});
    try{
      const extension=path.extname(req.file.originalname).toLowerCase();
      if(!(await isDocumentContentValid(req.file.path,extension))){
        await fs.unlink(req.file.path).catch(()=>{});
        return res.status(400).json({error:"Содержимое файла не соответствует заявленному формату"});
      }
      const storageKey=path.relative(uploadRoot,req.file.path);
      const client=await pool.connect();
      let committed=false;
      try{
        await client.query("BEGIN");
        const result=await client.query(
          `INSERT INTO object_documents(organization_id,object_id,uploaded_by,original_name,storage_key,content_type,file_size)
           VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,original_name,content_type,file_size,created_at`,
          [req.user.organization_id,req.params.id,req.user.id,req.file.originalname.slice(0,255),storageKey,req.file.mimetype,req.file.size]
        );
        await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'object.document_uploaded','object',$3,$4)",
          [req.user.organization_id,req.user.id,req.params.id,JSON.stringify({documentId:result.rows[0].id,name:result.rows[0].original_name})]);
        await client.query("INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) VALUES($1,NULL,'Добавлен документ объекта',$2,'object',$3)",
          [req.user.organization_id,req.file.originalname.slice(0,180),req.params.id]);
        await client.query("COMMIT");
        committed=true;
        res.status(201).json(result.rows[0]);
      }catch(error){
        if(!committed)await client.query("ROLLBACK").catch(()=>{});
        throw error;
      }finally{client.release();}
    }catch(error){await fs.unlink(req.file.path).catch(()=>{});next(error);}
  });
});

app.get("/api/objects/:id/documents/:documentId/download",requireAuth,requireModule("documents"),requirePermission("documents.view"),requireObjectInOrganization,async(req,res)=>{
  const result=await query("SELECT original_name,storage_key,content_type FROM object_documents WHERE id=$1 AND organization_id=$2 AND object_id=$3 AND deleted_at IS NULL",
    [req.params.documentId,req.user.organization_id,req.params.id]);
  if(!result.rowCount)return res.status(404).json({error:"Документ не найден"});
  let absolute;
  try{absolute=resolveDocumentStoragePath(uploadRoot,req.user.organization_id,req.params.id,result.rows[0].storage_key);}
  catch{return res.status(400).json({error:"Некорректный путь документа"});}
  if(!isPathInside(uploadRoot,absolute))return res.status(400).json({error:"Некорректный путь документа"});
  const realRoot=await fs.realpath(uploadRoot);
  const realFile=await fs.realpath(absolute).catch(()=>null);
  if(!realFile||!isPathInside(realRoot,realFile))return res.status(404).json({error:"Файл документа недоступен"});
  const stat=await fs.lstat(absolute).catch(()=>null);
  if(!stat?.isFile()||stat.isSymbolicLink())return res.status(404).json({error:"Файл документа недоступен"});
  res.type(result.rows[0].content_type);
  res.download(absolute,result.rows[0].original_name);
});

app.delete("/api/objects/:id/documents/:documentId",requireAuth,requireModule("documents"),requirePermission("documents.delete"),requireObjectInOrganization,async(req,res)=>{
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const result=await client.query(
      "UPDATE object_documents SET deleted_at=now() WHERE id=$1 AND organization_id=$2 AND object_id=$3 AND deleted_at IS NULL RETURNING id,storage_key,original_name,content_type,file_size,object_id",
      [req.params.documentId,req.user.organization_id,req.params.id]
    );
    if(!result.rowCount){
      await client.query("ROLLBACK");
      return res.status(404).json({error:"Документ не найден"});
    }
    const deleted=result.rows[0];
    await client.query("INSERT INTO trash_items(organization_id,entity_type,entity_id,payload,deleted_by,purge_after) VALUES($1,'object_document',$2,$3,$4,now()+make_interval(days=>COALESCE((SELECT trash_retention_days FROM organization_settings WHERE organization_id=$1),90)))",
      [req.user.organization_id,deleted.id,JSON.stringify(deleted),req.user.id]);
    await client.query(
      "INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'object.document_deleted','object',$3,$4)",
      [req.user.organization_id,req.user.id,req.params.id,JSON.stringify({name:deleted.original_name,trash:true})]
    );
    await client.query("COMMIT");
    res.json({deleted:true,trashed:true});
  }catch(error){
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  }finally{client.release();}
});


app.post("/api/objects", requireAuth, requirePermission("objects.create"), async (req,res) => {
  const parsed=z.object({
    name:z.string().trim().min(2).max(180),
    address:z.string().trim().max(500).optional(),
    customerId:z.string().uuid().optional().nullable(),
    responsibleIds:z.array(z.string().uuid()).max(50).default([]),
    staffUserIds:z.array(z.string().uuid()).max(100).default([]),
    departmentName:z.string().trim().max(120).optional(),
    contactName:z.string().trim().max(120).optional(),
    contactPhone:z.string().trim().max(50).optional(),
    notes:z.string().max(10000).optional(),
    publicDescription:z.string().max(2000).optional()
  }).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Проверьте данные объекта"});
  const v=parsed.data;
  if(v.departmentName&&!v.customerId)return res.status(400).json({error:"Сначала выберите заказчика для подразделения"});
  if(v.customerId){
    const customer=await query(
      `SELECT c.id FROM customers c
       WHERE c.id=$1 AND c.organization_id=$2 AND c.is_archived=false AND c.deleted_at IS NULL
         AND (
           $3='admin'
           OR EXISTS (
             SELECT 1 FROM objects o
             WHERE o.organization_id=c.organization_id AND o.customer_id=c.id AND o.is_archived=false
               AND serviceflow_can_access_object($2,$4,o.id)
           )
           OR NOT EXISTS (
             SELECT 1 FROM objects o
             WHERE o.organization_id=c.organization_id AND o.customer_id=c.id AND o.is_archived=false
           )
         )`,
      [v.customerId,req.user.organization_id,req.user.role,req.user.id]
    );
    if(!customer.rowCount)return res.status(400).json({error:"Заказчик не найден"});
    if(v.responsibleIds.length){
      const contacts=await query("SELECT id FROM customer_contacts WHERE organization_id=$1 AND customer_id=$2 AND id=ANY($3::uuid[]) AND is_active=true",[req.user.organization_id,v.customerId,v.responsibleIds]);
      if(contacts.rowCount!==new Set(v.responsibleIds).size)return res.status(400).json({error:"Ответственные должны относиться к выбранному заказчику"});
    }
  }else if(v.responsibleIds.length)return res.status(400).json({error:"Сначала выберите заказчика"});
  if(v.staffUserIds.length){
    const uniqueIds=new Set(v.staffUserIds);
    if(uniqueIds.size!==v.staffUserIds.length)return res.status(400).json({error:"Сотрудник указан несколько раз"});
    const eligible=await query("SELECT u.id FROM users u JOIN memberships m ON m.user_id=u.id AND m.organization_id=$1 AND m.is_active=true WHERE u.id=ANY($2::uuid[]) AND u.is_active=true",[req.user.organization_id,v.staffUserIds]);
    if(eligible.rowCount!==v.staffUserIds.length)return res.status(400).json({error:"Выберите действующих сотрудников своей организации"});
  }
  const client=await pool.connect();let result;
  try{
    await client.query("BEGIN");
    const departmentId=await resolveCustomerDepartment(client,req.user.organization_id,v.customerId||null,v.departmentName);
    result=await client.query(
      `INSERT INTO objects(organization_id,name,address,contact_name,contact_phone,notes,customer_id,department_id,public_description)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,name,address,contact_name,contact_phone,notes,customer_id,department_id,public_description,created_at`,
      [req.user.organization_id,v.name,v.address||null,v.contactName||null,v.contactPhone||null,v.notes||null,v.customerId||null,departmentId,v.publicDescription||""]
    );
    for(const contactId of v.responsibleIds)await client.query("INSERT INTO object_responsibles(organization_id,object_id,contact_id) VALUES($1,$2,$3)",[req.user.organization_id,result.rows[0].id,contactId]);
    for(const userId of v.staffUserIds)await client.query("INSERT INTO object_staff_assignments(organization_id,object_id,user_id,started_on,assigned_by) VALUES($1,$2,$3,CURRENT_DATE,$4)",[req.user.organization_id,result.rows[0].id,userId,req.user.id]);
    if(v.staffUserIds.length)await client.query("INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) SELECT $1,u.id,'Вас закрепили за объектом',$4,'object',$3 FROM users u WHERE u.id=ANY($2::uuid[])",[req.user.organization_id,v.staffUserIds,result.rows[0].id,result.rows[0].name]);
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'object.created','object',$3,$4)",[req.user.organization_id,req.user.id,result.rows[0].id,JSON.stringify({name:result.rows[0].name,customerId:v.customerId||null})]);
    await client.query("INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) VALUES($1,NULL,'Добавлен новый объект',$2,'object',$3)",[req.user.organization_id,result.rows[0].name,result.rows[0].id]);
    await client.query("COMMIT");
  }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
  res.status(201).json(result.rows[0]);
});


app.patch("/api/objects/:id", requireAuth, requirePermission("objects.edit"), async (req,res) => {
  const parsed=z.object({
    name:z.string().trim().min(2).max(180),
    address:z.string().trim().max(500).optional(),
    customerId:z.string().uuid().optional().nullable(),
    responsibleIds:z.array(z.string().uuid()).max(50).default([]),
    departmentName:z.string().trim().max(120).optional(),
    contactName:z.string().trim().max(120).optional(),
    contactPhone:z.string().trim().max(50).optional(),
    notes:z.string().max(10000).optional(),
    publicDescription:z.string().max(2000).optional()
  }).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Проверьте данные объекта"});
  const v=parsed.data;
  if(v.departmentName&&!v.customerId)return res.status(400).json({error:"Сначала выберите заказчика для подразделения"});
  if(v.customerId){
    const customer=await query(
      `SELECT c.id FROM customers c
       WHERE c.id=$1 AND c.organization_id=$2 AND c.is_archived=false AND c.deleted_at IS NULL
         AND (
           $3='admin'
           OR EXISTS (
             SELECT 1 FROM objects o
             WHERE o.organization_id=c.organization_id AND o.customer_id=c.id AND o.is_archived=false
               AND serviceflow_can_access_object($2,$4,o.id)
           )
           OR NOT EXISTS (
             SELECT 1 FROM objects o
             WHERE o.organization_id=c.organization_id AND o.customer_id=c.id AND o.is_archived=false
           )
         )`,
      [v.customerId,req.user.organization_id,req.user.role,req.user.id]
    );
    if(!customer.rowCount)return res.status(400).json({error:"Заказчик не найден или недоступен"});
    if(v.responsibleIds.length){
      const contacts=await query("SELECT id FROM customer_contacts WHERE organization_id=$1 AND customer_id=$2 AND id=ANY($3::uuid[]) AND is_active=true",[req.user.organization_id,v.customerId,v.responsibleIds]);
      if(contacts.rowCount!==new Set(v.responsibleIds).size)return res.status(400).json({error:"Ответственные должны относиться к выбранному заказчику"});
    }
  }else if(v.responsibleIds.length)return res.status(400).json({error:"Сначала выберите заказчика"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const current=await client.query("SELECT id FROM objects WHERE id=$1 AND organization_id=$2 AND is_archived=false AND ($3='admin' OR serviceflow_can_access_object($2,$4,id)) FOR UPDATE",[req.params.id,req.user.organization_id,req.user.role,req.user.id]);
    if(!current.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Объект не найден"});}
    const departmentId=await resolveCustomerDepartment(client,req.user.organization_id,v.customerId||null,v.departmentName);
    const result=await client.query(
      `UPDATE objects SET name=$1,address=$2,contact_name=$3,contact_phone=$4,notes=$5,customer_id=$6,department_id=$7,public_description=$8,updated_at=now()
       WHERE id=$9 AND organization_id=$10 AND is_archived=false
       RETURNING id,name,address,contact_name,contact_phone,notes,customer_id,department_id,public_description,created_at,updated_at`,
      [v.name,v.address||null,v.contactName||null,v.contactPhone||null,v.notes||null,v.customerId||null,departmentId,v.publicDescription||"",req.params.id,req.user.organization_id]
    );
    await client.query("DELETE FROM object_responsibles WHERE organization_id=$1 AND object_id=$2",[req.user.organization_id,req.params.id]);
    for(const contactId of v.responsibleIds)await client.query("INSERT INTO object_responsibles(organization_id,object_id,contact_id) VALUES($1,$2,$3)",[req.user.organization_id,req.params.id,contactId]);
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'object.updated','object',$3,$4)",
      [req.user.organization_id,req.user.id,req.params.id,JSON.stringify({name:v.name,customerId:v.customerId||null})]);
    await client.query("COMMIT");
    res.json(result.rows[0]);
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});

app.put("/api/objects/:id/staff-assignments", requireAuth, requirePermission("objects.edit"), async (req,res) => {
  const parsed=z.object({assignments:z.array(z.object({userId:z.string().uuid()}).strict()).max(100)}).strict().safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Проверьте список закреплённых сотрудников"});
  const ids=parsed.data.assignments.map(item=>item.userId);
  if(new Set(ids).size!==ids.length)return res.status(400).json({error:"Сотрудник указан несколько раз"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const object=await client.query("SELECT id FROM objects WHERE id=$1 AND organization_id=$2 AND is_archived=false AND ($3='admin' OR serviceflow_can_access_object($2,$4,id)) FOR UPDATE",[req.params.id,req.user.organization_id,req.user.role,req.user.id]);
    if(!object.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Объект не найден"});}
    if(ids.length){
      const eligible=await client.query(`SELECT u.id FROM users u JOIN memberships m ON m.user_id=u.id AND m.organization_id=$1 AND m.is_active=true WHERE u.id=ANY($2::uuid[]) AND u.is_active=true`,[req.user.organization_id,ids]);
      if(eligible.rowCount!==ids.length){await client.query("ROLLBACK");return res.status(400).json({error:"Выберите действующих сотрудников своей организации"});}
    }
    const current=await client.query("SELECT user_id FROM object_staff_assignments WHERE organization_id=$1 AND object_id=$2 AND ended_on IS NULL FOR UPDATE",[req.user.organization_id,req.params.id]);
    const currentIds=new Set(current.rows.map(row=>row.user_id));
    const nextIds=new Set(ids);
    const removed=[...currentIds].filter(id=>!nextIds.has(id));
    const added=ids.filter(id=>!currentIds.has(id));
    if(removed.length)await client.query("UPDATE object_staff_assignments SET ended_on=CURRENT_DATE,ended_at=now(),ended_by=$3 WHERE organization_id=$1 AND object_id=$2 AND user_id=ANY($4::uuid[]) AND ended_on IS NULL",[req.user.organization_id,req.params.id,req.user.id,removed]);
    for(const item of parsed.data.assignments)if(!currentIds.has(item.userId))await client.query("INSERT INTO object_staff_assignments(organization_id,object_id,user_id,started_on,assigned_by) VALUES($1,$2,$3,CURRENT_DATE,$4)",[req.user.organization_id,req.params.id,item.userId,req.user.id]);
    if(added.length||removed.length){
      await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'object.staff_assignments_changed','object',$3,$4)",[req.user.organization_id,req.user.id,req.params.id,JSON.stringify({added,removed})]);
      if(added.length)await client.query("INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) SELECT $1,u.id,'Вас закрепили за объектом',o.name,'object',o.id FROM users u JOIN objects o ON o.id=$2 AND o.organization_id=$1 WHERE u.id=ANY($3::uuid[])",[req.user.organization_id,req.params.id,added]);
      if(removed.length)await client.query("INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) SELECT $1,u.id,'Изменилось закрепление за объектом',o.name,'object',o.id FROM users u JOIN objects o ON o.id=$2 AND o.organization_id=$1 WHERE u.id=ANY($3::uuid[])",[req.user.organization_id,req.params.id,removed]);
    }
    const rows=await client.query(`SELECT a.id,a.user_id,u.full_name,a.started_on,a.ended_on,a.assigned_at,a.ended_at,a.assigned_by,assigner.full_name AS assigned_by_name,a.ended_by,ender.full_name AS ended_by_name FROM object_staff_assignments a JOIN users u ON u.id=a.user_id LEFT JOIN users assigner ON assigner.id=a.assigned_by LEFT JOIN users ender ON ender.id=a.ended_by WHERE a.organization_id=$1 AND a.object_id=$2 ORDER BY a.started_on DESC,a.assigned_at DESC`,[req.user.organization_id,req.params.id]);
    await client.query("COMMIT");
    res.json({items:rows.rows});
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});

app.post("/api/tickets/:id/claim", requireAuth, requireTicketWorkspace, requirePermission("tickets.claim"), requireTicketVisibility, async (req,res) => {
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const departmentAccess=await client.query(
      `SELECT t.department_folder_id FROM tickets t
       WHERE t.id=$1 AND t.organization_id=$2
         AND (t.department_folder_id IS NULL
           OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=t.organization_id AND fm.folder_id=t.department_folder_id AND fm.user_id=$3)
           OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=t.organization_id AND f.id=t.department_folder_id AND f.manager_id=$3))`,
      [req.params.id,req.user.organization_id,req.user.id]
    );
    if(!departmentAccess.rowCount){
      await client.query("ROLLBACK");
      return res.status(403).json({error:"Эта заявка находится в очереди другого подразделения"});
    }
    const absence=await client.query(
      `SELECT a.id FROM staff_absences a
       JOIN tickets t ON t.id=$3 AND t.organization_id=a.organization_id
       WHERE a.organization_id=$1 AND a.user_id=$2 AND a.status='approved'
         AND COALESCE(t.planned_at::date,CURRENT_DATE) BETWEEN a.starts_on AND a.ends_on
       LIMIT 1 FOR UPDATE OF a`,
      [req.user.organization_id,req.user.id,req.params.id]
    );
    if(absence.rowCount){
      await client.query("ROLLBACK");
      return res.status(409).json({error:"Вы не можете принять заявку во время зарегистрированного отсутствия"});
    }
    const result=await client.query(
      `UPDATE tickets SET assignee_id=$1,status='accepted',updated_at=now()
       WHERE id=$2 AND organization_id=$3 AND status='new' AND assignee_id IS NULL
       RETURNING id,status,assignee_id`,
      [req.user.id,req.params.id,req.user.organization_id]
    );
    if(!result.rowCount){
      await client.query("ROLLBACK");
      return res.status(409).json({error:"Заявка уже принята другим сотрудником или недоступна"});
    }
    await client.query(
      "INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'ticket.claimed','ticket',$3,$4)",
      [req.user.organization_id,req.user.id,req.params.id,JSON.stringify({fromStatus:"new",toStatus:"accepted",assigneeId:req.user.id})]
    );
    await client.query(
      "INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) VALUES($1,NULL,'Назначена заявка','Исполнитель принял заявку в работу','ticket',$2)",
      [req.user.organization_id,req.params.id]
    );
    await client.query("COMMIT");
    res.json(result.rows[0]);
  }catch(error){
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  }finally{
    client.release();
  }
});

app.patch("/api/tickets/:id/assignee", requireAuth, requireTicketWorkspace, requirePermission("tickets.assign"), requireTicketVisibility, async (req,res) => {
  const parsed=z.object({assigneeId:z.string().uuid().nullable()}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Укажите корректного исполнителя"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const ticket=await client.query(
      "SELECT id,status,assignee_id,object_id,planned_at,department_folder_id FROM tickets WHERE id=$1 AND organization_id=$2 FOR UPDATE",
      [req.params.id,req.user.organization_id]
    );
    if(!ticket.rowCount){
      await client.query("ROLLBACK");
      return res.status(404).json({error:"Заявка не найдена"});
    }
    const current=ticket.rows[0];
    if(["completed","cancelled"].includes(current.status)){
      await client.query("ROLLBACK");
      return res.status(409).json({error:"Нельзя менять исполнителя завершённой или отменённой заявки"});
    }
    if(!parsed.data.assigneeId&&["in_progress","waiting_equipment"].includes(current.status)){
      await client.query("ROLLBACK");
      return res.status(409).json({error:"Сначала назначьте другого исполнителя или измените статус заявки"});
    }
    if(parsed.data.assigneeId){
      const member=await client.query(
        "SELECT m.user_id FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.user_id=$1 AND m.organization_id=$2 AND m.is_active=true AND u.is_active=true AND (m.role='admin' OR (m.permissions @> '{\"tickets.view\":true}'::jsonb)) AND serviceflow_can_access_object($2,$1,$3) AND ($4::uuid IS NULL OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=$2 AND fm.folder_id=$4 AND fm.user_id=$1) OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=$2 AND f.id=$4 AND f.manager_id=$1) OR $5::boolean)",
        [parsed.data.assigneeId,req.user.organization_id,current.object_id,current.department_folder_id,req.user.role==="admin"]
      );
      if(!member.rowCount){
        await client.query("ROLLBACK");
        return res.status(400).json({error:"Исполнитель не найден, не имеет права просматривать заявки, заблокирован или не имеет доступа к объекту"});
      }
      const absence=await client.query(
        `SELECT id FROM staff_absences
         WHERE organization_id=$1 AND user_id=$2 AND status='approved'
           AND COALESCE($3::date,CURRENT_DATE) BETWEEN starts_on AND ends_on
         LIMIT 1 FOR UPDATE`,
        [req.user.organization_id,parsed.data.assigneeId,current.planned_at]
      );
      if(absence.rowCount){
        await client.query("ROLLBACK");
        return res.status(409).json({error:"Нельзя назначить заявку сотруднику на период его отсутствия"});
      }
    }
    const result=await client.query(
      `UPDATE tickets SET assignee_id=$1::uuid,status=CASE WHEN $1::uuid IS NULL AND status='accepted' THEN 'new' WHEN $1::uuid IS NOT NULL AND status='new' THEN 'accepted' ELSE status END,updated_at=now()
       WHERE id=$2 AND organization_id=$3 AND assignee_id IS NOT DISTINCT FROM $4::uuid AND status=$5
       RETURNING id,status,assignee_id`,
      [parsed.data.assigneeId,req.params.id,req.user.organization_id,current.assignee_id,current.status]
    );
    if(!result.rowCount){
      await client.query("ROLLBACK");
      return res.status(409).json({error:"Заявка уже изменилась другим сотрудником. Обновите карточку и повторите назначение."});
    }
    await client.query(
      "INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'ticket.assignee_changed','ticket',$3,$4)",
      [req.user.organization_id,req.user.id,req.params.id,JSON.stringify({fromAssigneeId:current.assignee_id,toAssigneeId:parsed.data.assigneeId,fromStatus:current.status,toStatus:result.rows[0].status})]
    );
    if(current.assignee_id&&current.assignee_id!==parsed.data.assigneeId){
      await client.query(
        "INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) VALUES($1,$2,'Изменён исполнитель заявки','Вас сняли с исполнения заявки','ticket',$3)",
        [req.user.organization_id,current.assignee_id,req.params.id]
      );
    }
    if(parsed.data.assigneeId&&current.assignee_id!==parsed.data.assigneeId){
      await client.query(
        "INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) VALUES($1,$2,'Назначена заявка','Вам назначена заявка','ticket',$3)",
        [req.user.organization_id,parsed.data.assigneeId,req.params.id]
      );
    }
    await client.query("COMMIT");
    res.json(result.rows[0]);
  }catch(error){
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  }finally{
    client.release();
  }
});


app.patch("/api/tickets/:id", requireAuth, requireTicketWorkspace, requirePermission("tickets.edit"), requireTicketVisibility, async (req,res) => {
  const parsed=z.object({
    title:z.string().trim().min(2).max(180),
    description:z.string().max(10000).optional(),
    locationText:z.string().trim().max(250).nullable().optional(),
    objectId:z.string().uuid().nullable().optional(),
    priority:z.enum(["low","normal","high","critical"]),
    plannedAt:z.string().datetime().nullable().optional(),
    deadlineAt:z.string().datetime().nullable().optional(),
    requesterName:z.string().trim().min(2).max(120).nullable().optional(),
    requesterPhone:z.string().trim().max(50).nullable().optional(),
    responsibleContactId:z.string().uuid().nullable().optional(),
    serviceRequestTypeId:z.string().uuid().nullable().optional(),
    departmentFolderId:z.string().uuid().nullable().optional()
  }).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Проверьте данные заявки"});
  const v=parsed.data;
  const priorityState=await query("SELECT source,reported_priority,priority,service_request_type_id,department_folder_id,object_id,location_text FROM tickets WHERE id=$1 AND organization_id=$2",[req.params.id,req.user.organization_id]);
  if(!priorityState.rowCount)return res.status(404).json({error:"Заявка не найдена"});
  const effectiveObjectId=v.objectId!==undefined?v.objectId:priorityState.rows[0].object_id;
  const effectiveLocationText=v.locationText!==undefined?v.locationText:priorityState.rows[0].location_text;
  if(priorityState.rows[0].source==="public"&&priorityState.rows[0].reported_priority==="high"&&priorityState.rows[0].priority!==v.priority){
    return res.status(409).json({error:"Для изменения подтверждённого приоритета укажите причину в блоке проверки срочности заявки"});
  }
  if(v.plannedAt&&v.deadlineAt&&new Date(v.deadlineAt)<new Date(v.plannedAt))return res.status(400).json({error:"Срок выполнения не может быть раньше планового выезда"});
  if(v.objectId){
    const object=await query("SELECT id FROM objects WHERE id=$1 AND organization_id=$2 AND is_archived=false AND ($3='admin' OR serviceflow_can_access_object($2,$4,id))",
      [v.objectId,req.user.organization_id,req.user.role,req.user.id]);
    if(!object.rowCount)return res.status(400).json({error:"Объект недоступен или не найден"});
  }
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const routing=await resolveTicketRouting(
      client,req.user.organization_id,
      v.serviceRequestTypeId!==undefined?v.serviceRequestTypeId:priorityState.rows[0].service_request_type_id,
      v.departmentFolderId!==undefined?v.departmentFolderId:priorityState.rows[0].department_folder_id
    );
    if(routing.error){await client.query("ROLLBACK");return res.status(400).json({error:routing.error});}
    if(routing.requiresObject&&!effectiveObjectId){await client.query("ROLLBACK");return res.status(400).json({error:"Для выбранного вида обращения необходимо указать объект"});}
    if(routing.requiresLocation&&!String(effectiveLocationText??"").trim()){await client.query("ROLLBACK");return res.status(400).json({error:"Для выбранного вида обращения укажите помещение или место"});}
    let responsible=null;
    if(v.responsibleContactId&&effectiveObjectId){
      const contact=await client.query(`SELECT cc.id,cc.full_name,cc.phone FROM object_responsibles r JOIN customer_contacts cc ON cc.id=r.contact_id AND cc.organization_id=r.organization_id WHERE r.organization_id=$1 AND r.object_id=$2 AND r.contact_id=$3 AND cc.is_active=true`,[req.user.organization_id,effectiveObjectId,v.responsibleContactId]);
      if(!contact.rowCount){await client.query("ROLLBACK");return res.status(400).json({error:"Ответственный не закреплён за выбранным объектом"});}
      responsible=contact.rows[0];
    }else if(effectiveObjectId){
      const contact=await client.query(`SELECT cc.id,cc.full_name,cc.phone FROM object_responsibles r JOIN customer_contacts cc ON cc.id=r.contact_id AND cc.organization_id=r.organization_id WHERE r.organization_id=$1 AND r.object_id=$2 AND cc.is_active=true ORDER BY cc.full_name LIMIT 1`,[req.user.organization_id,effectiveObjectId]);
      responsible=contact.rows[0]||null;
      if(!responsible){const legacy=await client.query("SELECT contact_name AS full_name,contact_phone AS phone FROM objects WHERE organization_id=$1 AND id=$2",[req.user.organization_id,effectiveObjectId]);responsible=legacy.rows[0]||null;}
    }
    const result=await client.query(
      `UPDATE tickets SET title=$1,description=$2,object_id=$3,priority=$4,
       planned_at=CASE WHEN $5::boolean THEN $6::timestamptz ELSE planned_at END,
       deadline_at=CASE WHEN $7::boolean THEN $8::timestamptz ELSE deadline_at END,
       requester_name=COALESCE($9,requester_name),requester_phone=COALESCE($10,requester_phone),responsible_contact_id=$11,responsible_name=$12,responsible_phone=$13,
       service_request_type_id=CASE WHEN $14::boolean THEN $15::uuid ELSE service_request_type_id END,
       department_folder_id=CASE WHEN $16::boolean THEN $17::uuid ELSE department_folder_id END,
       location_text=CASE WHEN $18::boolean THEN COALESCE($19,'') ELSE location_text END,
       default_team_id=$20::uuid,
       updated_at=now()
       WHERE id=$21 AND organization_id=$22
       RETURNING id,number,title,description,status,priority,object_id,planned_at,deadline_at,created_at,assignee_id,requester_name,requester_phone,responsible_contact_id,responsible_name,responsible_phone,service_request_type_id,department_folder_id,location_text,default_team_id`,
      [v.title,v.description||"",effectiveObjectId||null,v.priority,v.plannedAt!==undefined,v.plannedAt??null,v.deadlineAt!==undefined,v.deadlineAt??null,v.requesterName??null,v.requesterPhone??null,responsible?.id||null,responsible?.full_name||null,responsible?.phone||null,v.serviceRequestTypeId!==undefined,v.serviceRequestTypeId??null,v.departmentFolderId!==undefined,v.departmentFolderId??null,v.locationText!==undefined,v.locationText??null,routing.defaultTeamId,req.params.id,req.user.organization_id]
    );
    if(!result.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Заявка не найдена"});}
    if(routing.folderId&&routing.folderId!==priorityState.rows[0].department_folder_id){
      await client.query(
        `INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id)
         SELECT DISTINCT $1,recipients.user_id,'Заявка передана в подразделение',$2,'ticket',$3
         FROM (
           SELECT fm.user_id FROM organization_folder_members fm
           WHERE fm.organization_id=$1 AND fm.folder_id=$4
           UNION
           SELECT f.manager_id FROM organization_folders f
           WHERE f.organization_id=$1 AND f.id=$4 AND f.manager_id IS NOT NULL
           UNION
           SELECT m.user_id FROM memberships m
           WHERE m.organization_id=$1 AND m.is_active=true
             AND (m.role='admin' OR m.permissions @> '{"tickets.view":true,"tickets.view_all":true}'::jsonb)
           UNION
           SELECT $5::uuid WHERE $5::uuid IS NOT NULL
         ) recipients`,
        [req.user.organization_id,`Заявка №${result.rows[0].number} · ${result.rows[0].title}`,req.params.id,routing.folderId,req.user.id]
      );
    }
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'ticket.updated','ticket',$3,$4)",
      [req.user.organization_id,req.user.id,req.params.id,JSON.stringify({title:v.title,priority:v.priority,objectId:effectiveObjectId||null,serviceRequestTypeId:routing.requestTypeId,departmentFolderId:routing.folderId,locationText:effectiveLocationText??null})]);
    await client.query("COMMIT");
    res.json(result.rows[0]);
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});

app.patch("/api/tickets/:id/priority-review", requireAuth, requireTicketWorkspace, requirePermission("tickets.edit"), requireTicketVisibility, async (req,res) => {
  const parsed=z.object({
    priority:z.enum(["low","normal","high","critical"]),
    reason:z.string().trim().min(2).max(1000)
  }).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Выберите приоритет и укажите причину решения"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const current=await client.query(
      "SELECT id,number,priority,reported_priority,priority_review_status FROM tickets WHERE id=$1 AND organization_id=$2 FOR UPDATE",
      [req.params.id,req.user.organization_id]
    );
    if(!current.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Заявка не найдена"});}
    if(current.rows[0].reported_priority!=="high"){
      await client.query("ROLLBACK");
      return res.status(409).json({error:"Эта заявка не ожидает проверки высокой срочности"});
    }
    const result=await client.query(
      `UPDATE tickets SET priority=$1,priority_review_status=CASE WHEN $1='high' THEN 'confirmed' ELSE 'changed' END,
         priority_reviewed_by=$2,priority_reviewed_at=now(),priority_review_reason=$3,updated_at=now()
       WHERE id=$4 AND organization_id=$5
       RETURNING id,priority,priority_review_status,priority_reviewed_by,priority_reviewed_at,priority_review_reason`,
      [parsed.data.priority,req.user.id,parsed.data.reason,req.params.id,req.user.organization_id]
    );
    await client.query(
      "INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'ticket.priority_reviewed','ticket',$3,$4)",
      [req.user.organization_id,req.user.id,req.params.id,JSON.stringify({fromPriority:current.rows[0].priority,toPriority:parsed.data.priority,reportedPriority:current.rows[0].reported_priority,reason:parsed.data.reason})]
    );
    await client.query(
      "INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id,category) VALUES($1,NULL,'Проверена срочность заявки',$2,'ticket',$3,'ticket_status')",
      [req.user.organization_id,"Заявка №"+current.rows[0].number+": приоритет проверен диспетчером",req.params.id]
    );
    await client.query("COMMIT");
    res.json(result.rows[0]);
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});

app.patch("/api/tickets/:id/status", requireAuth, requireTicketWorkspace, requirePermission("tickets.edit"), requireTicketVisibility, async (req,res) => {
  const parsed=z.object({
    status:z.enum(["new","accepted","in_progress","waiting_equipment","completed","cancelled"]),
    nonCompletionReason:z.string().trim().min(2).max(1000).optional()
  }).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Проверьте статус и причину невыполнения"});
  if(parsed.data.status==="cancelled"&&!parsed.data.nonCompletionReason)
    return res.status(400).json({error:"Укажите причину невыполнения заявки"});
  const reason=parsed.data.status==="cancelled"?parsed.data.nonCompletionReason:null;
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const current=await client.query(
      "SELECT status FROM tickets WHERE id=$1 AND organization_id=$2 FOR UPDATE",
      [req.params.id,req.user.organization_id]
    );
    if(!current.rowCount){
      await client.query("ROLLBACK");
      return res.status(404).json({error:"Заявка не найдена"});
    }
    const result=await client.query(
      "UPDATE tickets SET status=$1,non_completion_reason=$2,completed_at=CASE WHEN $1='completed' THEN COALESCE(completed_at,now()) ELSE NULL END,updated_at=now() WHERE id=$3 AND organization_id=$4 AND status=$5 RETURNING id,status,non_completion_reason,completed_at",
      [parsed.data.status,reason,req.params.id,req.user.organization_id,current.rows[0].status]
    );
    if(!result.rowCount){
      await client.query("ROLLBACK");
      return res.status(409).json({error:"Заявка уже изменилась. Обновите карточку и повторите действие."});
    }
    await client.query(
      "INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'ticket.status_changed','ticket',$3,$4)",
      [req.user.organization_id,req.user.id,result.rows[0].id,JSON.stringify({fromStatus:current.rows[0].status,toStatus:parsed.data.status,nonCompletionReason:reason})]
    );
    await client.query(
      "INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) VALUES($1,NULL,'Изменён статус заявки',$2,'ticket',$3)",
      [req.user.organization_id,"Статус заявки изменён: "+parsed.data.status,result.rows[0].id]
    );
    await client.query("COMMIT");
    res.json(result.rows[0]);
  }catch(error){
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  }finally{
    client.release();
  }
});

app.patch("/api/tickets/:id/schedule", requireAuth, requireTicketWorkspace, requireTicketVisibility, async (req,res) => {
  const parsed=z.object({plannedAt:z.string().datetime().nullable(),deadlineAt:z.string().datetime().nullable()}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Укажите корректные дату и время"});
  const {plannedAt,deadlineAt}=parsed.data;
  const canEditDeadline=req.user.role==="admin"||req.user.permissions?.["tickets.edit"]===true;
  if(!canEditDeadline&&req.user.permissions?.["tickets.comment"]!==true)return res.status(403).json({error:"Недостаточно прав для планирования заявки"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const current=await client.query(
      "SELECT id,assignee_id,status,deadline_at FROM tickets WHERE id=$1 AND organization_id=$2 FOR UPDATE",
      [req.params.id,req.user.organization_id]
    );
    if(!current.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Заявка не найдена"});}
    const ticket=current.rows[0];
    const isLead=ticket.assignee_id===req.user.id;
    const participant=!canEditDeadline&&!isLead?await client.query(
      "SELECT 1 FROM ticket_assignees WHERE organization_id=$1 AND ticket_id=$2 AND user_id=$3 AND assignment_status='accepted' LIMIT 1 FOR UPDATE",
      [req.user.organization_id,req.params.id,req.user.id]
    ):null;
    if(!canEditDeadline&&!isLead&&!participant?.rowCount){await client.query("ROLLBACK");return res.status(403).json({error:"Плановый выезд может менять только назначенный участник заявки"});}
    if(["completed","cancelled"].includes(ticket.status)){await client.query("ROLLBACK");return res.status(409).json({error:"Нельзя менять план завершённой или отменённой заявки"});}
    const absenceCheckUserId=canEditDeadline&&!isLead?ticket.assignee_id:req.user.id;
    if(absenceCheckUserId&&plannedAt){
      const absence=await client.query(
        `SELECT id FROM staff_absences
         WHERE organization_id=$1 AND user_id=$2 AND status='approved'
           AND $3::date BETWEEN starts_on AND ends_on
         LIMIT 1 FOR UPDATE`,
        [req.user.organization_id,absenceCheckUserId,plannedAt]
      );
      if(absence.rowCount){
        await client.query("ROLLBACK");
        return res.status(409).json({error:"Плановый выезд попадает на период отсутствия исполнителя. Выберите другую дату или другого сотрудника."});
      }
    }
    const effectiveDeadline=canEditDeadline?deadlineAt:ticket.deadline_at;
    if(plannedAt&&effectiveDeadline&&new Date(effectiveDeadline)<new Date(plannedAt)){await client.query("ROLLBACK");return res.status(400).json({error:"Срок выполнения не может быть раньше планового выезда"});}
    const result=await client.query(
      "UPDATE tickets SET planned_at=$1,deadline_at=CASE WHEN $2::boolean THEN $3::timestamptz ELSE deadline_at END,updated_at=now() WHERE id=$4 AND organization_id=$5 RETURNING id,planned_at,deadline_at",
      [plannedAt,canEditDeadline,deadlineAt,req.params.id,req.user.organization_id]
    );
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'ticket.schedule_changed','ticket',$3,$4)",
      [req.user.organization_id,req.user.id,result.rows[0].id,JSON.stringify({planned_at:plannedAt,deadline_at:result.rows[0].deadline_at,deadline_changed:canEditDeadline})]);
    await client.query("INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) VALUES($1,NULL,'Обновлён план заявки',$2,'ticket',$3)",
      [req.user.organization_id,canEditDeadline?"Изменены плановый выезд или срок выполнения":"Исполнитель согласовал плановый выезд",result.rows[0].id]);
    await client.query("COMMIT");
    res.json(result.rows[0]);
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});

app.patch("/api/tickets/:id/employee-status", requireAuth, requireTicketWorkspace, requirePermission("tickets.comment"), requireTicketVisibility, async (req,res) => {
  const parsed=z.object({status:z.enum(["in_progress","completed"])}).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Недопустимый статус работы"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const found=await client.query(
      "SELECT id,assignee_id,status FROM tickets WHERE id=$1 AND organization_id=$2 FOR UPDATE",
      [req.params.id,req.user.organization_id]
    );
    if(!found.rowCount){
      await client.query("ROLLBACK");
      return res.status(404).json({error:"Заявка не найдена"});
    }
    const ticket=found.rows[0];
    const isLead=ticket.assignee_id===req.user.id;
    const participant=!isLead?await client.query(
      "SELECT 1 FROM ticket_assignees WHERE organization_id=$1 AND ticket_id=$2 AND user_id=$3 AND assignment_status='accepted' LIMIT 1 FOR UPDATE",
      [req.user.organization_id,ticket.id,req.user.id]
    ):null;
    if(!isLead&&!participant?.rowCount){
      await client.query("ROLLBACK");
      return res.status(403).json({error:"Изменять ход работ может только участник, подтвердивший заявку"});
    }
    if(parsed.data.status==="completed"&&!isLead){
      await client.query("ROLLBACK");
      return res.status(403).json({error:"Завершить заявку может основной исполнитель или руководитель"});
    }
    if(!["accepted","in_progress","waiting_equipment"].includes(ticket.status)){
      await client.query("ROLLBACK");
      return res.status(409).json({error:"Эта заявка уже закрыта или недоступна для изменения"});
    }
    if(parsed.data.status==="completed"){
      const report=await client.query(
        "SELECT 1 FROM ticket_reports WHERE organization_id=$1 AND ticket_id=$2 LIMIT 1",
        [req.user.organization_id,ticket.id]
      );
      if(!report.rowCount){
        await client.query("ROLLBACK");
        return res.status(409).json({error:"Перед завершением добавьте отчёт о выполненных работах"});
      }
    }
    const updated=await client.query(
      "UPDATE tickets SET status=$1,completed_at=CASE WHEN $1='completed' THEN COALESCE(completed_at,now()) ELSE NULL END,updated_at=now() WHERE id=$2 AND organization_id=$3 AND status=$5 AND ($4::boolean OR EXISTS (SELECT 1 FROM ticket_assignees ta WHERE ta.organization_id=$3 AND ta.ticket_id=$2 AND ta.user_id=$6 AND ta.assignment_status='accepted')) RETURNING id,status,completed_at",
      [parsed.data.status,ticket.id,req.user.organization_id,isLead,ticket.status,req.user.id]
    );
    if(!updated.rowCount){
      await client.query("ROLLBACK");
      return res.status(409).json({error:"Статус заявки уже изменился"});
    }
    await client.query(
      "INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'ticket.employee_status_changed','ticket',$3,$4)",
      [req.user.organization_id,req.user.id,ticket.id,JSON.stringify({from:ticket.status,to:parsed.data.status})]
    );
    await client.query(
      "INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) VALUES($1,NULL,'Изменён статус заявки',$2,'ticket',$3)",
      [req.user.organization_id,"Исполнитель обновил статус заявки",ticket.id]
    );
    await client.query("COMMIT");
    res.json(updated.rows[0]);
  }catch(error){
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  }finally{
    client.release();
  }
});

app.get("/api/tickets/:id/reports", requireAuth, requireTicketWorkspace, requirePermission("tickets.view"), requireTicketVisibility, async (req,res) => {
  const owns=await query("SELECT id FROM tickets WHERE id=$1 AND organization_id=$2",[req.params.id,req.user.organization_id]);
  if(!owns.rowCount) return res.status(404).json({error:"Заявка не найдена"});
  const result=await query(
    `SELECT r.id,r.findings,r.work_done,r.remaining_work,r.next_steps,r.resolution_type,r.created_at,u.full_name AS author_name
     FROM ticket_reports r JOIN users u ON u.id=r.author_id
     WHERE r.organization_id=$1 AND r.ticket_id=$2 ORDER BY r.created_at DESC`,
    [req.user.organization_id,req.params.id]
  );
  res.json({items:result.rows});
});

app.post("/api/tickets/:id/reports", requireAuth, requireTicketWorkspace, requirePermission("tickets.comment"), requireTicketVisibility, async (req,res) => {
  const parsed=z.object({findings:z.string().max(5000).optional(),workDone:z.string().trim().min(2).max(10000),remainingWork:z.string().max(5000).optional(),nextSteps:z.string().max(5000).optional(),resolutionType:z.enum(["fixed_onsite","resolved_remotely","self_resolved","cancelled","not_resolved"])}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Заполните результат выполненных работ"});
  const v=parsed.data,client=await pool.connect();
  try{
    await client.query("BEGIN");
    const owns=await client.query("SELECT id,assignee_id,status FROM tickets WHERE id=$1 AND organization_id=$2 FOR UPDATE",[req.params.id,req.user.organization_id]);
    if(!owns.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Заявка не найдена"});}
    const isLead=owns.rows[0].assignee_id===req.user.id;
    const participant=!isLead?await client.query(
      "SELECT 1 FROM ticket_assignees WHERE organization_id=$1 AND ticket_id=$2 AND user_id=$3 AND assignment_status='accepted' LIMIT 1 FOR UPDATE",
      [req.user.organization_id,req.params.id,req.user.id]
    ):null;
    if(req.user.role!=="admin"&&req.user.permissions?.["tickets.report_any"]!==true&&!isLead&&!participant?.rowCount){
      await client.query("ROLLBACK");return res.status(403).json({error:"Отчёт может добавить только назначенный или подтвердивший участие сотрудник"});
    }
    const result=await client.query(
      "INSERT INTO ticket_reports(organization_id,ticket_id,author_id,findings,work_done,remaining_work,next_steps,resolution_type) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,findings,work_done,remaining_work,next_steps,resolution_type,created_at",
      [req.user.organization_id,req.params.id,req.user.id,v.findings||"",v.workDone,v.remainingWork||"",v.nextSteps||"",v.resolutionType]
    );
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'ticket.report_added','ticket',$3,$4)",
      [req.user.organization_id,req.user.id,req.params.id,JSON.stringify({resolutionType:v.resolutionType})]);
    await client.query("INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) VALUES($1,NULL,'Добавлен отчёт по заявке',$2,'ticket',$3)",
      [req.user.organization_id,"По заявке добавлен отчёт о выполненных работах",req.params.id]);
    await client.query("COMMIT");
    res.status(201).json(result.rows[0]);
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});

app.get("/api/tickets/:id/comments", requireAuth, requireTicketWorkspace, requireModule("feedback"), requirePermission("tickets.view"), requireTicketVisibility, async (req,res) => {
  const owns=await query("SELECT id FROM tickets WHERE id=$1 AND organization_id=$2",[req.params.id,req.user.organization_id]);
  if(!owns.rowCount) return res.status(404).json({error:"Заявка не найдена"});
  const result=await query(
    `SELECT c.id,c.body,c.created_at,u.full_name AS author_name
     FROM ticket_comments c LEFT JOIN users u ON u.id=c.author_id
     WHERE c.organization_id=$1 AND c.ticket_id=$2 ORDER BY c.created_at`,
    [req.user.organization_id,req.params.id]
  );
  res.json({items:result.rows});
});

app.post("/api/tickets/:id/comments", requireAuth, requireTicketWorkspace, requireModule("feedback"), requirePermission("tickets.comment"), requireTicketVisibility, async (req,res) => {
  const parsed=z.object({body:z.string().trim().min(1).max(10000)}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Комментарий не должен быть пустым"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const owns=await client.query("SELECT id FROM tickets WHERE id=$1 AND organization_id=$2 FOR UPDATE",[req.params.id,req.user.organization_id]);
    if(!owns.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Заявка не найдена"});}
    const result=await client.query("INSERT INTO ticket_comments(organization_id,ticket_id,author_id,body) VALUES($1,$2,$3,$4) RETURNING id,body,created_at",
      [req.user.organization_id,req.params.id,req.user.id,parsed.data.body]);
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'ticket.comment_added','ticket',$3,$4)",
      [req.user.organization_id,req.user.id,req.params.id,JSON.stringify({commentId:result.rows[0].id})]);
    await client.query("INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) VALUES($1,NULL,'Новое сообщение по заявке',$2,'ticket',$3)",
      [req.user.organization_id,parsed.data.body.slice(0,180),req.params.id]);
    await client.query("COMMIT");
    res.status(201).json(result.rows[0]);
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});

app.post("/api/users", requireAuth, requirePermission("users.invite"), async (req,res) => {
  const parsed=z.object({
    login:z.string().trim().min(3).max(40).regex(/^[A-Za-zА-Яа-яЁё0-9._-]+$/).transform(v=>v.toLowerCase()),
    fullName:z.string().trim().min(2).max(120),
    password:z.string().min(1).max(200),
    role:z.enum(["manager","dispatcher","employee"]).default("employee")
  }).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Проверьте логин, ФИО и пароль"});
  const canManageRolePermissions=req.user.role==="admin"||req.user.permissions?.["users.manage_permissions"]===true;
  if(!canManageRolePermissions&&parsed.data.role!=="employee")return res.status(403).json({error:"Недостаточно прав для назначения этой роли"});
  const exists=await query("SELECT 1 FROM users WHERE lower(username)=$1",[parsed.data.login]);
  if(exists.rowCount)return res.status(409).json({error:"Такой логин уже занят"});
  const roleTemplate=await query("SELECT permissions FROM role_permissions WHERE organization_id=$1 AND role=$2",[req.user.organization_id,parsed.data.role]);
  const permissions=roleTemplate.rows[0]?.permissions||defaultRolePermissions[parsed.data.role];
  const hash=await bcrypt.hash(parsed.data.password,12);
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const created=await client.query("INSERT INTO users(username,email,full_name,password_hash) VALUES($1,NULL,$2,$3) RETURNING id,username,full_name",[parsed.data.login,parsed.data.fullName,hash]);
    const member=await client.query("INSERT INTO memberships(organization_id,user_id,role,permissions) VALUES($1,$2,$3,$4) RETURNING role",[req.user.organization_id,created.rows[0].id,parsed.data.role,JSON.stringify(permissions)]);
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'user.created','user',$3,$4)",
      [req.user.organization_id,req.user.id,created.rows[0].id,JSON.stringify({login:created.rows[0].username,fullName:created.rows[0].full_name,role:member.rows[0].role})]);
    await client.query("COMMIT");
    res.status(201).json({...created.rows[0],role:member.rows[0].role});
  }catch(error){
    await client.query("ROLLBACK");
    if(error.code==="23505")return res.status(409).json({error:"Такой логин уже занят"});
    console.error("user creation failed",error.message);
    res.status(500).json({error:"Не удалось создать сотрудника"});
  }finally{client.release();}
});

app.patch("/api/users/:id/profile",requireAuth,requirePermission("users.manage"),async(req,res)=>{
  const parsed=z.object({fullName:z.string().trim().min(2).max(120),profession:z.string().trim().max(100).optional().nullable()}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Укажите корректное ФИО"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const target=await client.query("SELECT role,full_name FROM users u JOIN memberships m ON m.user_id=u.id WHERE u.id=$1 AND m.organization_id=$2 FOR UPDATE OF u,m",[req.params.id,req.user.organization_id]);
    if(!target.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Сотрудник не найден"});}
    if(target.rows[0].role==="admin"&&req.user.role!=="admin"){await client.query("ROLLBACK");return res.status(403).json({error:"Изменять данные администратора может только администратор"});}
    const updated=await client.query("UPDATE users SET full_name=$1 WHERE id=$2 RETURNING id,username,full_name",[parsed.data.fullName,req.params.id]);
    const profession=(parsed.data.profession||"").trim()||null;
    await client.query("UPDATE memberships SET profession=$1 WHERE user_id=$2 AND organization_id=$3",[profession,req.params.id,req.user.organization_id]);
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'user.profile_updated','user',$3,$4)",
      [req.user.organization_id,req.user.id,req.params.id,JSON.stringify({previousName:target.rows[0].full_name,fullName:updated.rows[0].full_name,profession})]);
    await client.query("COMMIT");
    res.json(updated.rows[0]);
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});

app.get("/api/users", requireAuth, requirePermission("users.view"), async (req,res) => {
  const result=await query(
    `SELECT u.id,u.username,u.email,u.full_name,m.profession,m.is_active,m.role,m.permissions,m.created_at
     FROM memberships m JOIN users u ON u.id=m.user_id
     WHERE m.organization_id=$1 ORDER BY u.full_name LIMIT 500`,
    [req.user.organization_id]
  );
  res.json({items:result.rows});
});

app.get("/api/users/:id/object-access",requireAuth,requirePermission("users.manage_permissions"),async(req,res)=>{
  const member=await query("SELECT role FROM memberships WHERE organization_id=$1 AND user_id=$2",[req.user.organization_id,req.params.id]);
  if(!member.rowCount)return res.status(404).json({error:"Пользователь не найден"});
  const [settings,assigned]=await Promise.all([
    query("SELECT restricted,override_enabled FROM user_object_access_settings WHERE organization_id=$1 AND user_id=$2",[req.user.organization_id,req.params.id]),
    query("SELECT object_id FROM user_object_access WHERE organization_id=$1 AND user_id=$2 ORDER BY object_id",[req.user.organization_id,req.params.id])
  ]);
  res.json({restricted:settings.rows[0]?.restricted===true,overrideEnabled:settings.rows[0]?.override_enabled===true,objectIds:assigned.rows.map(row=>row.object_id)});
});

app.put("/api/users/:id/object-access",requireAuth,requirePermission("users.manage_permissions"),async(req,res)=>{
  if(req.params.id===req.user.id&&req.user.role!=="admin")return res.status(403).json({error:"Нельзя изменять собственные ограничения доступа"});
  const parsed=z.object({restricted:z.boolean(),overrideEnabled:z.boolean().optional().default(true),objectIds:z.array(z.string().uuid()).max(500)}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Проверьте список доступных объектов"});
  const member=await query("SELECT role FROM memberships WHERE organization_id=$1 AND user_id=$2",[req.user.organization_id,req.params.id]);
  if(!member.rowCount)return res.status(404).json({error:"Пользователь не найден"});
  if(member.rows[0].role==="admin")return res.status(400).json({error:"Для администратора ограничения объектов не применяются"});
  const uniqueIds=[...new Set(parsed.data.objectIds)];
  const owned=uniqueIds.length?await query("SELECT id FROM objects WHERE organization_id=$1 AND id=ANY($2::uuid[]) AND is_archived=false",[req.user.organization_id,uniqueIds]):{rows:[]};
  if(owned.rows.length!==uniqueIds.length)return res.status(400).json({error:"Список содержит объект из другой организации или архивный объект"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    await client.query(`INSERT INTO user_object_access_settings(organization_id,user_id,restricted,override_enabled,updated_at)
      VALUES($1,$2,$3,$4,now()) ON CONFLICT(organization_id,user_id) DO UPDATE SET restricted=EXCLUDED.restricted,override_enabled=EXCLUDED.override_enabled,updated_at=now()`,
      [req.user.organization_id,req.params.id,parsed.data.restricted,parsed.data.overrideEnabled]);
    await client.query("DELETE FROM user_object_access WHERE organization_id=$1 AND user_id=$2",[req.user.organization_id,req.params.id]);
    if(uniqueIds.length)await client.query("INSERT INTO user_object_access(organization_id,user_id,object_id) SELECT $1,$2,unnest($3::uuid[])",[req.user.organization_id,req.params.id,uniqueIds]);
    await client.query("COMMIT");
  }catch(error){await client.query("ROLLBACK");throw error;}
  finally{client.release();}
  await query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'user.object_access_changed','user',$3,$4)",
    [req.user.organization_id,req.user.id,req.params.id,JSON.stringify({restricted:parsed.data.restricted,objectIds:uniqueIds})]);
  res.json({restricted:parsed.data.restricted,overrideEnabled:parsed.data.overrideEnabled,objectIds:uniqueIds});
});

app.get("/api/settings/role-permissions",requireAuth,requirePermission("users.manage_permissions"),async(req,res)=>{
  const role=z.enum(["manager","dispatcher","employee"]).safeParse(req.query.role);
  if(!role.success)return res.status(400).json({error:"Укажите корректную роль"});
  const result=await query("SELECT permissions FROM role_permissions WHERE organization_id=$1 AND role=$2",[req.user.organization_id,role.data]);
  res.json({role:role.data,permissions:result.rows[0]?.permissions||defaultRolePermissions[role.data]});
});

app.put("/api/settings/role-permissions",requireAuth,requirePermission("users.manage_permissions"),async(req,res)=>{
  const parsed=z.object({role:z.enum(["manager","dispatcher","employee"]),permissions:z.record(z.string(),z.boolean())}).safeParse(req.body);
  if(!parsed.success||Object.keys(parsed.data?.permissions||{}).some(key=>!allowedPermissionKeys.has(key)))
    return res.status(400).json({error:"Проверьте набор разрешений роли"});
  if(req.user.role!=="admin"&&parsed.data.role===req.user.role)return res.status(403).json({error:"Нельзя изменять шаблон прав собственной роли"});
  const normalized=Object.fromEntries([...allowedPermissionKeys].map(key=>[key,parsed.data.permissions[key]===true]));
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    await client.query(
      "INSERT INTO role_permissions(organization_id,role,permissions,updated_at) VALUES($1,$2,$3::jsonb,now()) ON CONFLICT(organization_id,role) DO UPDATE SET permissions=EXCLUDED.permissions,updated_at=now()",
      [req.user.organization_id,parsed.data.role,JSON.stringify(normalized)]
    );
    await client.query(
      "UPDATE memberships SET permissions=$1::jsonb WHERE organization_id=$2 AND role=$3 AND permissions_customized=false",
      [JSON.stringify(normalized),req.user.organization_id,parsed.data.role]
    );
    await client.query(
      "INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'role.permissions_updated','organization',$1,$3)",
      [req.user.organization_id,req.user.id,JSON.stringify({role:parsed.data.role,permissions:normalized})]
    );
    await client.query("COMMIT");
  }catch(error){await client.query("ROLLBACK");throw error;}
  finally{client.release();}
  res.json({role:parsed.data.role,permissions:normalized});
});

app.get("/api/settings/role-object-access",requireAuth,requirePermission("users.manage_permissions"),async(req,res)=>{
  const role=z.enum(["manager","dispatcher","employee"]).safeParse(req.query.role);
  if(!role.success)return res.status(400).json({error:"Укажите корректную роль"});
  const [settings,assigned]=await Promise.all([
    query("SELECT restricted FROM role_object_access_settings WHERE organization_id=$1 AND role=$2",[req.user.organization_id,role.data]),
    query("SELECT object_id FROM role_object_access WHERE organization_id=$1 AND role=$2 ORDER BY object_id",[req.user.organization_id,role.data])
  ]);
  res.json({role:role.data,restricted:settings.rows[0]?.restricted===true,objectIds:assigned.rows.map(row=>row.object_id)});
});

app.put("/api/settings/role-object-access",requireAuth,requirePermission("users.manage_permissions"),async(req,res)=>{
  const parsed=z.object({role:z.enum(["manager","dispatcher","employee"]),restricted:z.boolean(),objectIds:z.array(z.string().uuid()).max(500)}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Проверьте настройки доступа роли"});
  if(req.user.role!=="admin"&&parsed.data.role===req.user.role)return res.status(403).json({error:"Нельзя изменять ограничения собственной роли"});
  const uniqueIds=[...new Set(parsed.data.objectIds)];
  const owned=uniqueIds.length?await query("SELECT id FROM objects WHERE organization_id=$1 AND id=ANY($2::uuid[]) AND is_archived=false",[req.user.organization_id,uniqueIds]):{rows:[]};
  if(owned.rows.length!==uniqueIds.length)return res.status(400).json({error:"Список содержит объект из другой организации или архивный объект"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    await client.query(`INSERT INTO role_object_access_settings(organization_id,role,restricted,updated_at)
      VALUES($1,$2,$3,now()) ON CONFLICT(organization_id,role) DO UPDATE SET restricted=EXCLUDED.restricted,updated_at=now()`,
      [req.user.organization_id,parsed.data.role,parsed.data.restricted]);
    await client.query("DELETE FROM role_object_access WHERE organization_id=$1 AND role=$2",[req.user.organization_id,parsed.data.role]);
    if(uniqueIds.length)await client.query("INSERT INTO role_object_access(organization_id,role,object_id) SELECT $1,$2,unnest($3::uuid[])",[req.user.organization_id,parsed.data.role,uniqueIds]);
    await client.query("COMMIT");
  }catch(error){await client.query("ROLLBACK");throw error;}
  finally{client.release();}
  await query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'role.object_access_changed','organization',$1,$3)",
    [req.user.organization_id,req.user.id,JSON.stringify({role:parsed.data.role,restricted:parsed.data.restricted,objectIds:uniqueIds})]);
  res.json({role:parsed.data.role,restricted:parsed.data.restricted,objectIds:uniqueIds});
});

app.patch("/api/users/:id/permissions", requireAuth, requirePermission("users.manage_permissions"), async (req,res) => {
  if(req.params.id===req.user.id&&req.user.role!=="admin")return res.status(403).json({error:"Нельзя изменять собственные права"});
  const parsed=z.object({role:z.enum(["manager","dispatcher","employee"]).optional(),permissions:z.record(z.string(),z.boolean())}).safeParse(req.body);
  if(!parsed.success||Object.keys(parsed.data?.permissions||{}).some(key=>!allowedPermissionKeys.has(key)))return res.status(400).json({error:"Проверьте набор прав"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const target=await client.query("SELECT role FROM memberships WHERE user_id=$1 AND organization_id=$2 FOR UPDATE",[req.params.id,req.user.organization_id]);
    if(!target.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Пользователь не найден в организации"});}
    if(target.rows[0].role==="admin"&&req.user.role!=="admin"){await client.query("ROLLBACK");return res.status(403).json({error:"Нельзя изменять права другого администратора"});}
    if(target.rows[0].role==="admin"&&parsed.data.role){await client.query("ROLLBACK");return res.status(400).json({error:"Нельзя изменить роль администратора через управление сотрудниками"});}
    const result=await client.query(
      "UPDATE memberships SET permissions=$1,role=COALESCE($2,role),permissions_customized=true WHERE user_id=$3 AND organization_id=$4 RETURNING user_id,role,permissions",
      [JSON.stringify(parsed.data.permissions),parsed.data.role||null,req.params.id,req.user.organization_id]
    );
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'user.permissions_changed','user',$3,$4)",
      [req.user.organization_id,req.user.id,req.params.id,JSON.stringify({role:result.rows[0].role,permissions:result.rows[0].permissions})]);
    await client.query("COMMIT");
    res.json(result.rows[0]);
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});

app.patch("/api/users/:id/active", requireAuth, requirePermission("users.manage"), async (req,res) => {
  const parsed=z.object({isActive:z.boolean()}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Укажите состояние учётной записи"});
  if(req.params.id===req.user.id&&!parsed.data.isActive)return res.status(400).json({error:"Нельзя заблокировать собственную учётную запись"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const target=await client.query("SELECT role,is_active FROM memberships WHERE user_id=$1 AND organization_id=$2 FOR UPDATE",[req.params.id,req.user.organization_id]);
    if(!target.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Пользователь не найден"});}
    if(target.rows[0].role==="admin"&&req.user.role!=="admin"){await client.query("ROLLBACK");return res.status(403).json({error:"Нельзя блокировать учётную запись администратора"});}
    const result=await client.query(
      "UPDATE memberships SET is_active=$1,session_version=session_version+CASE WHEN is_active AND $1=false THEN 1 ELSE 0 END WHERE user_id=$2 AND organization_id=$3 RETURNING user_id,is_active",
      [parsed.data.isActive,req.params.id,req.user.organization_id]
    );
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'user.activation_changed','user',$3,$4)",
      [req.user.organization_id,req.user.id,req.params.id,JSON.stringify({wasActive:target.rows[0].is_active,isActive:result.rows[0].is_active})]);
    await client.query("COMMIT");
    res.json(result.rows[0]);
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});

app.post("/api/users/:id/password-reset-link",requireAuth,requirePermission("users.manage"),async(req,res)=>{
  const token=randomBytes(32).toString("base64url");
  const tokenHash=createHash("sha256").update(token).digest("hex");
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const target=await client.query("SELECT u.id,u.is_active,m.role,m.is_active AS membership_active FROM users u JOIN memberships m ON m.user_id=u.id WHERE u.id=$1 AND m.organization_id=$2 FOR UPDATE OF u,m",[req.params.id,req.user.organization_id]);
    if(!target.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Сотрудник не найден"});}
    if(target.rows[0].role==="admin"&&req.user.role!=="admin"){await client.query("ROLLBACK");return res.status(403).json({error:"Нельзя создавать ссылку для другого администратора"});}
    if(!target.rows[0].is_active||!target.rows[0].membership_active){await client.query("ROLLBACK");return res.status(409).json({error:"Нельзя создать ссылку для учётной записи с закрытым доступом"});}
    await client.query("UPDATE user_password_reset_tokens SET used_at=now() WHERE user_id=$1 AND organization_id=$2 AND used_at IS NULL",[req.params.id,req.user.organization_id]);
    await client.query("INSERT INTO user_password_reset_tokens(organization_id,user_id,token_hash,expires_at,created_by) VALUES($1,$2,$3,now()+interval '30 minutes',$4)",[req.user.organization_id,req.params.id,tokenHash,req.user.id]);
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'user.password_reset_link_created','user',$3,'{}')",[req.user.organization_id,req.user.id,req.params.id]);
    await client.query("COMMIT");
    res.status(201).json({resetPath:"/reset-password?token="+token,expiresInMinutes:30});
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});

app.post("/api/auth/password-reset",passwordLimiter,async(req,res)=>{
  const parsed=z.object({token:z.string().min(32).max(200),newPassword:z.string().min(1).max(200)}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Укажите корректную ссылку и новый пароль"});
  const tokenHash=createHash("sha256").update(parsed.data.token).digest("hex");
  const passwordHash=await bcrypt.hash(parsed.data.newPassword,12);
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const reset=await client.query("SELECT id,user_id,organization_id FROM user_password_reset_tokens WHERE token_hash=$1 AND used_at IS NULL AND expires_at>now() FOR UPDATE",[tokenHash]);
    if(!reset.rowCount){await client.query("ROLLBACK");return res.status(400).json({error:"Ссылка недействительна, уже использована или срок её действия истёк"});}
    await client.query("UPDATE users SET password_hash=$1,password_changed_at=now() WHERE id=$2",[passwordHash,reset.rows[0].user_id]);
    await client.query("UPDATE memberships SET session_version=session_version+1 WHERE user_id=$1",[reset.rows[0].user_id]);
    await client.query("UPDATE user_password_reset_tokens SET used_at=now() WHERE id=$1",[reset.rows[0].id]);
    await client.query("UPDATE user_password_reset_tokens SET used_at=now() WHERE user_id=$1 AND used_at IS NULL",[reset.rows[0].user_id]);
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'user.password_reset_completed','user',$2,'{}')",[reset.rows[0].organization_id,reset.rows[0].user_id]);
    await client.query("COMMIT");
    res.json({changed:true});
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});

app.post("/api/users/invitations", requireAuth, requirePermission("users.invite"), async (req,res) => {
  const parsed=z.object({fullName:z.string().trim().min(2).max(120),profession:z.string().trim().max(100).optional().nullable(),role:z.enum(["manager","dispatcher","employee"]).default("employee"),permissions:z.record(z.string(),z.boolean()).default({})}).safeParse(req.body);
  if(!parsed.success||Object.keys(parsed.data?.permissions||{}).some(key=>!allowedPermissionKeys.has(key)))return res.status(400).json({error:"Проверьте данные приглашения"});
  const canManageRolePermissions=req.user.role==="admin"||req.user.permissions?.["users.manage_permissions"]===true;
  if(!canManageRolePermissions&&(parsed.data.role!=="employee"||Object.keys(parsed.data.permissions).length))return res.status(403).json({error:"Для приглашения руководителей или назначения индивидуальных прав требуется разрешение на управление правами"});
  const token=randomBytes(32).toString("base64url"),tokenHash=createHash("sha256").update(token).digest("hex"),v=parsed.data;
  const roleTemplate=await query("SELECT permissions FROM role_permissions WHERE organization_id=$1 AND role=$2",[req.user.organization_id,v.role]);
  const permissions={...(roleTemplate.rows[0]?.permissions||defaultRolePermissions[v.role]),...v.permissions};
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const result=await client.query(`INSERT INTO invitations(organization_id,email,full_name,profession,role,permissions,permissions_customized,token_hash,expires_at,created_by)
      VALUES($1,NULL,$2,$3,$4,$5,$6,$7,now()+interval '24 hours',$8) RETURNING id,full_name,profession,role,expires_at`,
      [req.user.organization_id,v.fullName,(v.profession||"").trim()||null,v.role,JSON.stringify(permissions),Object.keys(v.permissions).length>0,tokenHash,req.user.id]);
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'user.invitation_created','invitation',$3,$4)",
      [req.user.organization_id,req.user.id,result.rows[0].id,JSON.stringify({fullName:v.fullName,role:v.role})]);
    await client.query("COMMIT");
    res.status(201).json({...result.rows[0],invitePath:"/invite?token="+token});
  }catch(error){
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  }finally{client.release();}
});

app.post("/api/users/accept-invitation", authLimiter, async (req,res) => {
  const parsed=z.object({token:z.string().min(32).max(200),login:z.string().trim().min(3).max(40).regex(/^[A-Za-zА-Яа-яЁё0-9._-]+$/).transform(v=>v.toLowerCase()),password:z.string().min(1).max(200)}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Укажите корректный логин и пароль"});
  const tokenHash=createHash("sha256").update(parsed.data.token).digest("hex"),client=await pool.connect();
  try{
    await client.query("BEGIN");
    const inv=await client.query("SELECT * FROM invitations WHERE token_hash=$1 AND accepted_at IS NULL AND expires_at>now() FOR UPDATE",[tokenHash]);
    if(!inv.rowCount){await client.query("ROLLBACK");return res.status(400).json({error:"Приглашение недействительно или истекло"});}
    const i=inv.rows[0],duplicate=await client.query("SELECT id FROM users WHERE lower(username)=$1 FOR UPDATE",[parsed.data.login]);
    if(duplicate.rowCount){await client.query("ROLLBACK");return res.status(409).json({error:"Такой логин уже занят. Выберите другой."});}
    const hash=await bcrypt.hash(parsed.data.password,12);
    const created=await client.query("INSERT INTO users(username,email,full_name,password_hash) VALUES($1,NULL,$2,$3) RETURNING id,username,email,full_name",[parsed.data.login,i.full_name,hash]);
    const membership=await client.query(`INSERT INTO memberships(organization_id,user_id,role,permissions,permissions_customized,profession) VALUES($1,$2,$3,$4,$5,$6)
      ON CONFLICT(organization_id,user_id) DO UPDATE SET role=EXCLUDED.role,permissions=EXCLUDED.permissions,permissions_customized=EXCLUDED.permissions_customized,profession=EXCLUDED.profession,is_active=true RETURNING organization_id,role,session_version`,
      [i.organization_id,created.rows[0].id,i.role,JSON.stringify(i.permissions),i.permissions_customized===true,i.profession||null]);
    await client.query("UPDATE invitations SET accepted_at=now() WHERE id=$1",[i.id]);
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'user.invitation_accepted','user',$3,$4)",
      [i.organization_id,created.rows[0].id,created.rows[0].id,JSON.stringify({invitationId:i.id,role:i.role})]);
    await client.query("COMMIT");
    const u=created.rows[0],m=membership.rows[0];
    const accessToken=await issueSession(u,m,res);
    res.status(201).json({token:accessToken,user:{id:u.id,login:u.username,fullName:u.full_name,role:m.role}});
  }catch(error){await client.query("ROLLBACK");if(error.code==="23505")return res.status(409).json({error:"Такой логин уже занят"});console.error("invite acceptance failed",error.message);res.status(500).json({error:"Не удалось принять приглашение"});}
  finally{client.release();}
});

app.get("/api/procurement", requireAuth, requireTicketWorkspace, requireModule("procurement"), requirePermission("procurement.view"), async (req,res) => {
  const result=await query(
    `SELECT p.id,p.item_name,p.quantity,p.unit,p.reason,p.comment,p.status,p.pickup_location,p.responsible_name,p.decision_comment,p.created_at,
      u.full_name AS requester_name,o.name AS object_name,t.number AS ticket_number
     FROM procurement_requests p
     JOIN users u ON u.id=p.requested_by
     LEFT JOIN objects o ON o.id=p.object_id AND o.organization_id=p.organization_id
     LEFT JOIN tickets t ON t.id=p.ticket_id AND t.organization_id=p.organization_id
     WHERE p.organization_id=$1 AND (p.ticket_id IS NULL OR t.workspace=$5) AND ($4::boolean OR p.requested_by=$2)
       AND (COALESCE(p.object_id,t.object_id) IS NULL OR $3='admin'
         OR serviceflow_can_access_object($1,$2,COALESCE(p.object_id,t.object_id)))
     ORDER BY p.created_at DESC LIMIT 300`,
    [req.user.organization_id,req.user.id,req.user.role,hasTeamProcurementAccess(req.user),req.ticketWorkspace]
  );
  res.json({items:result.rows});
});

app.post("/api/procurement", requireAuth, requireTicketWorkspace, requireModule("procurement"), requirePermission("procurement.create"), async (req,res) => {
  const parsed=z.object({
    itemName:z.string().trim().min(2).max(180),
    quantity:z.coerce.number().positive().max(100000),
    unit:z.string().trim().max(24).optional(),
    objectId:z.string().uuid().optional().nullable(),
    ticketId:z.string().uuid().optional().nullable(),
    reason:z.string().trim().min(2).max(3000),
    comment:z.string().max(3000).optional()
  }).safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:"Проверьте данные запроса"});
  const v=parsed.data;
  if(v.objectId){
    const object=await query(
      `SELECT o.id FROM objects o WHERE o.id=$1 AND o.organization_id=$2
       AND ($3='admin' OR serviceflow_can_access_object($2,$4,o.id))`,
      [v.objectId,req.user.organization_id,req.user.role,req.user.id]
    );
    if(!object.rowCount)return res.status(400).json({error:"Объект недоступен или не найден"});
  }
  if(v.ticketId){
    const ticket=await query(
      `SELECT t.id FROM tickets t WHERE t.id=$1 AND t.organization_id=$2 AND t.workspace=$6
       AND (
         $5::boolean OR t.assignee_id=$4 OR t.created_by=$4
         OR (t.status='new' AND t.assignee_id IS NULL AND (
           t.department_folder_id IS NULL
           OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=t.organization_id AND fm.folder_id=t.department_folder_id AND fm.user_id=$4)
           OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=t.organization_id AND f.id=t.department_folder_id AND f.manager_id=$4)
         ))
         OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=t.organization_id AND fm.folder_id=t.department_folder_id AND fm.user_id=$4)
         OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=t.organization_id AND f.id=t.department_folder_id AND f.manager_id=$4)
       )
       AND ($3='admin' OR t.object_id IS NULL
         OR serviceflow_can_access_object($2,$4,t.object_id))`,
      [v.ticketId,req.user.organization_id,req.user.role,req.user.id,hasTeamTicketAccess(req.user),req.ticketWorkspace]
    );
    if(!ticket.rowCount)return res.status(400).json({error:"Заявка недоступна или не найдена"});
  }
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const result=await client.query(
      `INSERT INTO procurement_requests(organization_id,requested_by,object_id,ticket_id,item_name,quantity,unit,reason,comment)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,item_name,quantity,unit,reason,status,created_at`,
      [req.user.organization_id,req.user.id,v.objectId||null,v.ticketId||null,v.itemName,v.quantity,v.unit||"шт.",v.reason,v.comment||""]
    );
    await client.query("INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) VALUES($1,NULL,'Новый запрос на оборудование',$2,'procurement',$3)",
      [req.user.organization_id,v.itemName,result.rows[0].id]);
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'procurement.request_created','procurement',$3,$4)",
      [req.user.organization_id,req.user.id,result.rows[0].id,JSON.stringify({itemName:v.itemName,quantity:v.quantity,unit:v.unit||"шт.",objectId:v.objectId||null,ticketId:v.ticketId||null})]);
    await client.query("COMMIT");
    res.status(201).json(result.rows[0]);
  }catch(error){
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  }finally{
    client.release();
  }
});

app.post("/api/procurement/:id/confirm-received", requireAuth, requireTicketWorkspace, requireModule("procurement"), requirePermission("procurement.receive"), async (req,res) => {
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const result=await client.query(
      `UPDATE procurement_requests SET status='received',updated_at=now()
       WHERE id=$1 AND organization_id=$2 AND status='ready_for_pickup'
         AND ((requested_by=$3 AND (COALESCE(object_id,(SELECT t.object_id FROM tickets t WHERE t.id=procurement_requests.ticket_id AND t.organization_id=procurement_requests.organization_id)) IS NULL OR $4='admin' OR serviceflow_can_access_object($2,$3,COALESCE(object_id,(SELECT t.object_id FROM tickets t WHERE t.id=procurement_requests.ticket_id AND t.organization_id=procurement_requests.organization_id)))))
           OR ($5::boolean
             AND (COALESCE(object_id,(SELECT t.object_id FROM tickets t WHERE t.id=procurement_requests.ticket_id AND t.organization_id=procurement_requests.organization_id)) IS NULL OR $4='admin' OR serviceflow_can_access_object($2,$3,COALESCE(object_id,(SELECT t.object_id FROM tickets t WHERE t.id=procurement_requests.ticket_id AND t.organization_id=procurement_requests.organization_id))))))
       RETURNING id,status,requested_by,item_name`,
      [req.params.id,req.user.organization_id,req.user.id,req.user.role,hasTeamProcurementAccess(req.user)]
    );
    if(!result.rowCount){
      await client.query("ROLLBACK");
      return res.status(409).json({error:"Запрос не найден, недоступен или оборудование ещё не готово к получению"});
    }
    await client.query(
      "INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) VALUES($1,$2,'Получение оборудования подтверждено',$3,'procurement',$4)",
      [req.user.organization_id,result.rows[0].requested_by,result.rows[0].item_name,result.rows[0].id]
    );
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'procurement.received_confirmed','procurement',$3,$4)",
      [req.user.organization_id,req.user.id,result.rows[0].id,JSON.stringify({itemName:result.rows[0].item_name})]);
    await client.query("COMMIT");
    res.json({id:result.rows[0].id,status:result.rows[0].status});
  }catch(error){
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  }finally{
    client.release();
  }
});

app.patch("/api/procurement/:id", requireAuth, requireTicketWorkspace, requireModule("procurement"), requirePermission("procurement.review"), async (req,res) => {
  const parsed=z.object({
    status:z.enum(["under_review","needs_clarification","approved","rejected","ordered","ready_for_pickup"]),
    pickupLocation:z.string().max(300).optional(),
    responsibleName:z.string().max(120).optional(),
    decisionComment:z.string().max(2000).optional()
  }).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Недопустимое изменение запроса"});
  const v=parsed.data;
  if(v.status==="ready_for_pickup"&&!v.pickupLocation?.trim())return res.status(400).json({error:"Укажите место получения оборудования"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const result=await client.query(
      `UPDATE procurement_requests SET status=$1,pickup_location=COALESCE($2,pickup_location),
        responsible_name=COALESCE($3,responsible_name),decision_comment=COALESCE($4,decision_comment),updated_at=now()
       WHERE id=$5 AND organization_id=$6
         AND (COALESCE(object_id,(SELECT t.object_id FROM tickets t WHERE t.id=procurement_requests.ticket_id AND t.organization_id=procurement_requests.organization_id)) IS NULL OR $7='admin' OR serviceflow_can_access_object($6,$8,COALESCE(object_id,(SELECT t.object_id FROM tickets t WHERE t.id=procurement_requests.ticket_id AND t.organization_id=procurement_requests.organization_id))))
       RETURNING id,requested_by,item_name,status`,
      [v.status,v.pickupLocation??null,v.responsibleName??null,v.decisionComment??null,req.params.id,req.user.organization_id,req.user.role,req.user.id]
    );
    if(!result.rowCount){
      await client.query("ROLLBACK");
      return res.status(404).json({error:"Запрос не найден"});
    }
    const p=result.rows[0];
    const titles={under_review:"Запрос на закупку принят в работу",needs_clarification:"Нужно уточнение по запросу",approved:"Запрос на закупку согласован",rejected:"Запрос на закупку отклонён",ordered:"Оборудование заказано",ready_for_pickup:"Оборудование поступило и готово к получению"};
    await client.query(
      "INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) VALUES($1,$2,$3,$4,'procurement',$5)",
      [req.user.organization_id,p.requested_by,titles[v.status],v.decisionComment||(v.status==="ready_for_pickup"?[v.pickupLocation,v.responsibleName].filter(Boolean).join(" · "):""),p.id]
    );
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'procurement.status_changed','procurement',$3,$4)",
      [req.user.organization_id,req.user.id,p.id,JSON.stringify({status:p.status,decisionComment:v.decisionComment||"",pickupLocation:v.pickupLocation||null,responsibleName:v.responsibleName||null})]);
    await client.query("COMMIT");
    res.json({id:p.id,status:p.status});
  }catch(error){
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  }finally{
    client.release();
  }
});

const notificationPreferenceDefaults = {
  ticket_assigned:true,
  ticket_reassigned:true,
  ticket_status:true,
  ticket_comments:true,
  ticket_reports:true,
  object_updates:true,
  maintenance:true,
  procurement:true,
  contracts:true,
  team:true,
  system:true
};
const notificationPreferenceSchema=z.object({
  ticket_assigned:z.boolean(),
  ticket_reassigned:z.boolean(),
  ticket_status:z.boolean(),
  ticket_comments:z.boolean(),
  ticket_reports:z.boolean(),
  object_updates:z.boolean(),
  maintenance:z.boolean(),
  procurement:z.boolean(),
  contracts:z.boolean(),
  team:z.boolean(),
  system:z.boolean()
}).strict();

app.get("/api/notifications/preferences",requireAuth,async(req,res)=>{
  const result=await query(
    "SELECT preferences FROM notification_preferences WHERE organization_id=$1 AND user_id=$2",
    [req.user.organization_id,req.user.id]
  );
  res.json({preferences:{...notificationPreferenceDefaults,...(result.rows[0]?.preferences||{})}});
});

app.put("/api/notifications/preferences",requireAuth,async(req,res)=>{
  const parsed=notificationPreferenceSchema.safeParse(req.body?.preferences);
  if(!parsed.success)return res.status(400).json({error:"Проверьте настройки уведомлений"});
  const result=await query(
    `INSERT INTO notification_preferences(organization_id,user_id,preferences)
     VALUES($1,$2,$3::jsonb)
     ON CONFLICT(organization_id,user_id)
     DO UPDATE SET preferences=EXCLUDED.preferences,updated_at=now()
     RETURNING preferences`,
    [req.user.organization_id,req.user.id,JSON.stringify(parsed.data)]
  );
  res.json({preferences:{...notificationPreferenceDefaults,...result.rows[0].preferences}});
});


const pushSubscriptionSchema=z.object({
  endpoint:z.string().url().max(2048).refine(value=>{
    const url=new URL(value),host=url.hostname.toLowerCase();
    return url.protocol==="https:"&&!url.username&&!url.password&&!url.port&&(
      host==="fcm.googleapis.com"||host==="web.push.apple.com"||
      host.endsWith(".push.services.mozilla.com")||host==="push.services.mozilla.com"||
      host.endsWith(".notify.windows.com")||host.endsWith(".push.services.opera.com")
    );
  }),
  expirationTime:z.number().int().positive().nullable().optional(),
  keys:z.object({
    p256dh:z.string().min(40).max(200).regex(/^[A-Za-z0-9_-]+$/),
    auth:z.string().min(16).max(100).regex(/^[A-Za-z0-9_-]+$/)
  }).strict()
}).strict();

app.get("/api/push/config",requireAuth,(_req,res)=>{
  res.json({enabled:Boolean(runtimeConfig.vapidPublicKey),publicKey:runtimeConfig.vapidPublicKey||null});
});

app.get("/api/push/subscriptions",requireAuth,async(req,res)=>{
  const result=await query(
    `SELECT id,device_label,user_agent,created_at,last_used_at
     FROM push_subscriptions
     WHERE organization_id=$1 AND user_id=$2 AND disabled_at IS NULL
     ORDER BY created_at DESC`,
    [req.user.organization_id,req.user.id]
  );
  res.json({items:result.rows});
});

app.post("/api/push/subscriptions",requireAuth,async(req,res)=>{
  if(!runtimeConfig.vapidPublicKey)return res.status(503).json({error:"Push-уведомления ещё не настроены администратором"});
  const parsed=z.object({
    subscription:pushSubscriptionSchema,
    deviceLabel:z.string().trim().min(1).max(80).optional()
  }).strict().safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Проверьте данные push-подписки"});
  const userAgent=String(req.get("user-agent")||"").slice(0,500);
  const detectedLabel=parsed.data.deviceLabel||(
    /iPhone|iPad|iPod/i.test(userAgent)?"Apple iPhone/iPad":
    /Android/i.test(userAgent)?"Android":
    /Windows/i.test(userAgent)?"Компьютер Windows":
    /Macintosh|Mac OS/i.test(userAgent)?"Компьютер Mac":"Это устройство"
  );
  const {endpoint,keys}=parsed.data.subscription;
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const membership=await client.query(
      "SELECT user_id FROM memberships WHERE organization_id=$1 AND user_id=$2 AND is_active=true FOR UPDATE",
      [req.user.organization_id,req.user.id]
    );
    if(!membership.rowCount){
      await client.query("ROLLBACK");
      return res.status(403).json({error:"Учётная запись организации неактивна"});
    }
    const deviceLimit=await client.query(
      "SELECT count(*)::int AS count FROM push_subscriptions WHERE organization_id=$1 AND user_id=$2 AND disabled_at IS NULL AND endpoint<>$3",
      [req.user.organization_id,req.user.id,endpoint]
    );
    if(deviceLimit.rows[0].count>=10){
      await client.query("ROLLBACK");
      return res.status(409).json({error:"Можно подключить не более 10 устройств. Отключите старое устройство и повторите попытку."});
    }
    const result=await client.query(
      "INSERT INTO push_subscriptions(organization_id,user_id,endpoint,p256dh,auth,device_label,user_agent) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(endpoint) DO UPDATE SET p256dh=EXCLUDED.p256dh,auth=EXCLUDED.auth,device_label=EXCLUDED.device_label,user_agent=EXCLUDED.user_agent,disabled_at=NULL,last_used_at=NULL WHERE push_subscriptions.organization_id=EXCLUDED.organization_id AND push_subscriptions.user_id=EXCLUDED.user_id RETURNING id,device_label,created_at,last_used_at",
      [req.user.organization_id,req.user.id,endpoint,keys.p256dh,keys.auth,detectedLabel,userAgent]
    );
    if(!result.rowCount){
      await client.query("ROLLBACK");
      return res.status(409).json({error:"Эта push-подписка уже связана с другой учётной записью"});
    }
    await client.query("COMMIT");
    res.status(201).json({item:result.rows[0]});
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});

app.delete("/api/push/subscriptions/:id",requireAuth,async(req,res)=>{
  if(!z.string().uuid().safeParse(req.params.id).success)return res.status(404).json({error:"Подписка устройства не найдена"});
  const result=await query(
    `UPDATE push_subscriptions SET disabled_at=now()
     WHERE id=$1 AND organization_id=$2 AND user_id=$3 AND disabled_at IS NULL
     RETURNING id`,
    [req.params.id,req.user.organization_id,req.user.id]
  );
  if(!result.rowCount)return res.status(404).json({error:"Подписка устройства не найдена"});
  res.json({removed:true,id:req.params.id});
});

app.get("/api/notifications", requireAuth, requireTicketWorkspace, async (req,res) => {
  const result=await query(
    `SELECT n.id,n.title,n.body,n.entity_type,n.entity_id,COALESCE(nr.read_at,n.read_at) AS read_at,n.created_at
     FROM notifications n LEFT JOIN notification_reads nr ON nr.notification_id=n.id AND nr.user_id=$2
     WHERE n.organization_id=$1 AND (n.user_id=$2 OR n.user_id IS NULL)
       AND (n.entity_type NOT IN ('object','ticket','maintenance_plan','procurement') OR n.entity_id IS NULL
         OR (n.entity_type='object' AND ($3='admin'
           OR serviceflow_can_access_object($1,$2,n.entity_id)))
         OR (n.entity_type='ticket' AND EXISTS(SELECT 1 FROM tickets t WHERE t.id=n.entity_id AND t.organization_id=$1 AND t.workspace=$7
           AND (
             $5::boolean OR t.assignee_id=$2 OR t.created_by=$2
             OR (t.status='new' AND t.assignee_id IS NULL AND (
               t.department_folder_id IS NULL
               OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=t.organization_id AND fm.folder_id=t.department_folder_id AND fm.user_id=$2)
               OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=t.organization_id AND f.id=t.department_folder_id AND f.manager_id=$2)
             ))
             OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=t.organization_id AND fm.folder_id=t.department_folder_id AND fm.user_id=$2)
             OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=t.organization_id AND f.id=t.department_folder_id AND f.manager_id=$2)
           )
           AND ($3='admin' OR t.object_id IS NULL
             OR serviceflow_can_access_object($1,$2,t.object_id))))
         OR (n.entity_type='maintenance_plan' AND EXISTS(SELECT 1 FROM maintenance_plans mp WHERE mp.id=n.entity_id AND mp.organization_id=$1 AND ($4::boolean OR mp.assigned_to IS NULL OR mp.assigned_to=$2) AND ($3='admin' OR serviceflow_can_access_object($1,$2,mp.object_id))))
         OR (n.entity_type='procurement' AND EXISTS(SELECT 1 FROM procurement_requests pr WHERE pr.id=n.entity_id AND pr.organization_id=$1 AND ($6::boolean OR pr.requested_by=$2) AND (pr.ticket_id IS NULL OR EXISTS(SELECT 1 FROM tickets pt WHERE pt.id=pr.ticket_id AND pt.organization_id=pr.organization_id AND pt.workspace=$7)) AND (COALESCE(pr.object_id,(SELECT t.object_id FROM tickets t WHERE t.id=pr.ticket_id AND t.organization_id=pr.organization_id)) IS NULL OR $3='admin' OR serviceflow_can_access_object($1,$2,COALESCE(pr.object_id,(SELECT t.object_id FROM tickets t WHERE t.id=pr.ticket_id AND t.organization_id=pr.organization_id)))))))
     ORDER BY n.created_at DESC LIMIT 50`,
    [req.user.organization_id,req.user.id,req.user.role,req.user.role==='admin'||req.user.permissions?.['maintenance.manage']===true,hasTeamTicketAccess(req.user),hasTeamProcurementAccess(req.user),req.ticketWorkspace]
  );
  res.json({items:result.rows});
});

app.patch("/api/notifications/:id/read", requireAuth, requireTicketWorkspace, async (req,res) => {
  const found=await query(
    `SELECT n.id,n.user_id FROM notifications n WHERE n.id=$1 AND n.organization_id=$2 AND (n.user_id=$3 OR n.user_id IS NULL)
     AND (n.entity_type NOT IN ('object','ticket','maintenance_plan','procurement') OR n.entity_id IS NULL
       OR (n.entity_type='object' AND ($4='admin'
         OR serviceflow_can_access_object($2,$3,n.entity_id)))
       OR (n.entity_type='ticket' AND EXISTS(SELECT 1 FROM tickets t WHERE t.id=n.entity_id AND t.organization_id=$2 AND t.workspace=$8
         AND (
           $6::boolean OR t.assignee_id=$3 OR t.created_by=$3
           OR (t.status='new' AND t.assignee_id IS NULL AND (
             t.department_folder_id IS NULL
             OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=t.organization_id AND fm.folder_id=t.department_folder_id AND fm.user_id=$3)
             OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=t.organization_id AND f.id=t.department_folder_id AND f.manager_id=$3)
           ))
           OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=t.organization_id AND fm.folder_id=t.department_folder_id AND fm.user_id=$3)
           OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=t.organization_id AND f.id=t.department_folder_id AND f.manager_id=$3)
         )
         AND ($4='admin' OR t.object_id IS NULL
           OR serviceflow_can_access_object($2,$3,t.object_id))))
       OR (n.entity_type='maintenance_plan' AND EXISTS(SELECT 1 FROM maintenance_plans mp WHERE mp.id=n.entity_id AND mp.organization_id=$2 AND ($5::boolean OR mp.assigned_to IS NULL OR mp.assigned_to=$3) AND ($4='admin' OR serviceflow_can_access_object($2,$3,mp.object_id))))
       OR (n.entity_type='procurement' AND EXISTS(SELECT 1 FROM procurement_requests pr WHERE pr.id=n.entity_id AND pr.organization_id=$2 AND ($7::boolean OR pr.requested_by=$3) AND (pr.ticket_id IS NULL OR EXISTS(SELECT 1 FROM tickets pt WHERE pt.id=pr.ticket_id AND pt.organization_id=pr.organization_id AND pt.workspace=$8)) AND (COALESCE(pr.object_id,(SELECT t.object_id FROM tickets t WHERE t.id=pr.ticket_id AND t.organization_id=pr.organization_id)) IS NULL OR $4='admin' OR serviceflow_can_access_object($2,$3,COALESCE(pr.object_id,(SELECT t.object_id FROM tickets t WHERE t.id=pr.ticket_id AND t.organization_id=pr.organization_id)))))))`,
    [req.params.id,req.user.organization_id,req.user.id,req.user.role,req.user.role==='admin'||req.user.permissions?.['maintenance.manage']===true,hasTeamTicketAccess(req.user),hasTeamProcurementAccess(req.user),req.ticketWorkspace]
  );
  if(!found.rowCount)return res.status(404).json({error:"Уведомление не найдено"});
  if(found.rows[0].user_id===null){
    await query("INSERT INTO notification_reads(notification_id,user_id) VALUES($1,$2) ON CONFLICT(notification_id,user_id) DO UPDATE SET read_at=now()",
      [req.params.id,req.user.id]);
  }else{
    await query("UPDATE notifications SET read_at=now() WHERE id=$1 AND organization_id=$2 AND user_id=$3",
      [req.params.id,req.user.organization_id,req.user.id]);
  }
  res.json({id:req.params.id,read_at:new Date().toISOString()});
});

app.use((err,_req,res,_next)=>{
  console.error("api error",err.message);
  if(err instanceof multer.MulterError)
    return res.status(err.code==="LIMIT_FILE_SIZE"?413:400).json({error:err.code==="LIMIT_FILE_SIZE"?"Файл превышает лимит 10 МБ":"Ошибка загрузки файла"});
  if(err.message==="Недопустимый формат файла")return res.status(400).json({error:err.message});
  if(err.type==="entity.too.large")return res.status(413).json({error:"Размер запроса превышает допустимый лимит"});
  if(err instanceof SyntaxError&&err.status===400&&Object.prototype.hasOwnProperty.call(err,"body"))
    return res.status(400).json({error:"Некорректный формат JSON"});
  res.status(500).json({error:"Внутренняя ошибка сервера"});
});
const port=runtimeConfig.port;
await migrate();
startPushDeliveryWorker();
startRetentionWorker();
startTicketScheduleReminderWorker();
const server=app.listen(port,"0.0.0.0",()=>console.log(`ServiceFlow API listening on ${port}`));
let shuttingDown=false;
async function shutdown(signal){
  if(shuttingDown){
    console.error(`ServiceFlow API received repeated ${signal}; exiting immediately.`);
    process.exit(1);
  }
  shuttingDown=true;
  console.log(`ServiceFlow API received ${signal}; stopping new requests and draining active work...`);
  const forceExit=setTimeout(()=>{
    console.error("Graceful shutdown timed out after 30 seconds; forcing process exit.");
    process.exit(1);
  },30000);
  forceExit.unref();

  const httpClosed=new Promise(resolve=>{
    server.close(error=>{
      if(error){
        console.error("HTTP server shutdown failed:",error.message);
        process.exitCode=1;
      }
      resolve();
    });
  });
  const workerStopped=Promise.all([stopPushDeliveryWorker(),stopRetentionWorker(),stopTicketScheduleReminderWorker()]).catch(error=>{
    console.error("Push worker shutdown failed:",error.message);
    process.exitCode=1;
  });

  await Promise.all([httpClosed,workerStopped]);
  try{await pool.end();}
  catch(dbError){
    console.error("Database pool shutdown failed:",dbError.message);
    process.exitCode=1;
  }
  clearTimeout(forceExit);
  console.log("ServiceFlow API shutdown complete.");
}
process.on("SIGTERM",()=>void shutdown("SIGTERM"));
process.on("SIGINT",()=>void shutdown("SIGINT"));