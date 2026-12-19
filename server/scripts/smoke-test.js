import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import assert from "node:assert/strict";
import pg from "pg";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { createPushDeliveryWorker } from "../src/push-delivery.js";
import { createTicketScheduleReminderWorker } from "../src/ticket-schedule-reminders.js";
import { cleanupExpiredRefreshSessions } from "../src/sessions.js";

const port=Number(process.env.SMOKE_PORT||3199);
const uploadRoot=await fs.mkdtemp("/tmp/serviceflow-smoke-uploads-");
const base=`http://127.0.0.1:${port}/api`;
const setupToken=process.env.SETUP_TOKEN;
if(!setupToken||setupToken.length<24)throw new Error("SETUP_TOKEN is required for smoke tests");
const child=spawn(process.execPath,["src/index.js"],{
  cwd:process.cwd(),
  env:{...process.env,PORT:String(port),UPLOAD_DIR:uploadRoot,CORS_ORIGIN:"https://allowed.example.com",JWT_SECRET:process.env.JWT_SECRET||"serviceflow-smoke-jwt-secret-at-least-32-characters"},
  stdio:["ignore","pipe","pipe"]
});
let childOutput="";
child.stdout.on("data",chunk=>childOutput+=chunk);
child.stderr.on("data",chunk=>childOutput+=chunk);

let invitationClientSequence=0;
async function call(path,{method="GET",token,body,expected=200,headers={}}={}){
  // Keep legacy smoke scenarios valid under the required requester identity fields.
  // Individual tests can still override either value when exercising validation.
  if(method==="POST"&&path==="/tickets"&&body){
    body={requesterName:"CI Dispatcher",requesterPhone:"+37120000000",...body};
  }
  const requestHeaders={
    ...(token?{Authorization:`Bearer ${token}`}:{}),
    ...(body?{"Content-Type":"application/json"}:{}),
    ...headers
  };
  // Each invitation acceptance represents a separate invitee/client in this
  // smoke test; keep the API rate-limit test independent of test ordering.
  if(path==="/users/accept-invitation"&&!requestHeaders["X-Forwarded-For"]){
    invitationClientSequence++;
    requestHeaders["X-Forwarded-For"]=`198.51.100.${100+invitationClientSequence}`;
  }
  const response=await fetch(base+path,{
    method,
    headers:requestHeaders,
    body:body?JSON.stringify(body):undefined
  });
  const raw=await response.text();
  let data={};
  try{data=raw?JSON.parse(raw):{};}catch{}
  assert.equal(response.status,expected,`${method} ${path}: expected ${expected}, got ${response.status}: ${raw}${response.status>=500?"\\nAPI logs: "+childOutput:""}`);
  return data;
}

try{
  let ready=false;
  for(let attempt=0;attempt<60;attempt++){
    if(child.exitCode!==null)throw new Error(`API exited early: ${childOutput}`);
    try{const response=await fetch(base+"/health");if(response.ok){ready=true;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,500));
  }
  assert.equal(ready,true,`API did not become ready: ${childOutput}`);
  const allowedOrigin=await fetch(base+"/health",{headers:{Origin:"https://allowed.example.com"}});
  assert.equal(allowedOrigin.headers.get("access-control-allow-origin"),"https://allowed.example.com","configured CORS origin is allowed");
  assert.equal(allowedOrigin.headers.get("access-control-allow-credentials"),null,"credentialed CORS is not enabled by default");
  const foreignOrigin=await fetch(base+"/health",{headers:{Origin:"https://foreign.example.net"}});
  assert.equal(foreignOrigin.headers.get("access-control-allow-origin"),null,"foreign CORS origin is not granted access");
  const malformedJson=await fetch(base+"/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:"{"});
  assert.equal(malformedJson.status,400,"malformed JSON receives a client error instead of an internal server error");
  assert.equal((await malformedJson.json()).error,"Некорректный формат JSON");
  const oversizedJson=await fetch(base+"/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({padding:"x".repeat(270*1024)})});
  assert.equal(oversizedJson.status,413,"oversized JSON requests are rejected with HTTP 413");

  const slug="serviceflow";
  const password="x";
  const querySetupTokenResponse=await fetch(base+"/setup/initialize?setupToken="+encodeURIComponent(setupToken),{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({login:"admin",password})
  });
  assert.equal(querySetupTokenResponse.status,403,"setup token in the URL query string is ignored; the token must be sent in the POST body");
  assert.match(querySetupTokenResponse.headers.get("cache-control")||"",/no-store/i,"setup responses are never cached");
  const setupStatusBefore=await call("/setup/status");
  assert.equal(setupStatusBefore.initialized,false,"setup status is false before the first organization exists");
  await call("/setup/initialize",{method:"POST",expected:403,body:{login:"admin",password,setupToken:"incorrect-setup-token"}});
  await call("/setup/initialize",{method:"POST",expected:400,body:{login:"admin",password,setupToken,operatingMode:"unknown"}});
  const initialized=await call("/setup/initialize",{method:"POST",expected:201,body:{login:"admin",password,setupToken,operatingMode:"service_provider"}});
  assert.ok(initialized.token);
  assert.equal(initialized.user.login,"admin");
  const setupStatusAfter=await call("/setup/status");
  assert.equal(setupStatusAfter.initialized,true,"setup status remains initialized after bootstrap");

  await call("/setup/initialize",{method:"POST",expected:409,body:{login:"admin",password,setupToken}});

  await call("/auth/login",{method:"POST",expected:400,body:{organizationSlug:slug,login:"admin",password:"x".repeat(201)}});
  const login=await call("/auth/login",{method:"POST",body:{organizationSlug:slug,login:"admin",password}});
  assert.ok(login.token);
  const initialOrganizationSettings=await call("/settings",{token:login.token});
  assert.equal(initialOrganizationSettings.operating_mode,"service_provider","first-run workflow selection is saved during organization creation");
  const contactSettings=await call("/settings/contacts",{token:login.token});
  assert.deepEqual(contactSettings.contacts,{
    companyMobilePhone:"",
    companyLandlinePhone:"",
    companyEmail:"",
    dispatcherMobilePhone:"",
    dispatcherLandlinePhone:"",
    dispatcherEmail:""
  },"new organization starts with empty public contact details");
  const savedContacts=await call("/settings/contacts",{method:"PATCH",token:login.token,body:{
    companyMobilePhone:"+371 20000000",
    companyLandlinePhone:"+371 60000000",
    companyEmail:"office@example.org",
    dispatcherMobilePhone:"+371 21111111",
    dispatcherLandlinePhone:"+371 61111111",
    dispatcherEmail:"dispatch@example.org"
  }});
  assert.equal(savedContacts.contacts.dispatcherMobilePhone,"+371 21111111","dispatcher mobile contact is saved");
  assert.equal(savedContacts.contacts.companyEmail,"office@example.org","company email is saved");
  await call("/settings/contacts",{method:"PATCH",token:login.token,expected:400,body:{
    companyMobilePhone:"",
    companyLandlinePhone:"",
    companyEmail:"not-an-email",
    dispatcherMobilePhone:"",
    dispatcherLandlinePhone:"",
    dispatcherEmail:""
  }});
  const storageStats=await call("/settings/storage",{token:login.token});
  assert.ok(Number.isFinite(storageStats.usedPercent)&&storageStats.usedPercent>=0&&storageStats.usedPercent<=100,"admin storage monitor reports disk usage");
  assert.ok(storageStats.totalBytes>0&&storageStats.databaseBytes>0,"admin storage monitor reports disk and PostgreSQL sizes");

  // Exercise the production cleanup SQL against PostgreSQL, not only a mocked query.
  const sessionCleanupDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  const cleanupFamilyId=randomUUID();
  try{
    await sessionCleanupDb.query(
      `INSERT INTO refresh_sessions(user_id,organization_id,family_id,token_hash,expires_at)
       SELECT $1,$2,$3,md5(random()::text || clock_timestamp()::text || n::text),
              CASE WHEN n<=501 THEN now()-interval '10 years' ELSE now()+interval '10 years' END
       FROM generate_series(1,502) AS series(n)`,
      [initialized.user.id,initialized.organization.id,cleanupFamilyId]
    );
    const firstCleanup=await cleanupExpiredRefreshSessions(sql=>sessionCleanupDb.query(sql));
    assert.equal(firstCleanup,500,"refresh-session cleanup deletes no more than one 500-row batch");
    let familyRows=await sessionCleanupDb.query(
      "SELECT count(*) FILTER(WHERE expires_at<=now())::int AS expired,count(*) FILTER(WHERE expires_at>now())::int AS active FROM refresh_sessions WHERE family_id=$1",
      [cleanupFamilyId]
    );
    assert.equal(familyRows.rows[0].expired,1,"one expired row remains for the next bounded cleanup pass");
    assert.equal(familyRows.rows[0].active,1,"unexpired refresh sessions are preserved");
    const secondCleanup=await cleanupExpiredRefreshSessions(sql=>sessionCleanupDb.query(sql));
    assert.equal(secondCleanup,1,"a subsequent cleanup pass removes the remaining expired row");
    familyRows=await sessionCleanupDb.query(
      "SELECT count(*)::int AS total FROM refresh_sessions WHERE family_id=$1",
      [cleanupFamilyId]
    );
    assert.equal(familyRows.rows[0].total,1,"only the unexpired refresh session remains");
  }finally{
    await sessionCleanupDb.query("DELETE FROM refresh_sessions WHERE family_id=$1",[cleanupFamilyId]);
    await sessionCleanupDb.end();
  }

  const authOrigin=`http://127.0.0.1:${port}`;
  const cookieLoginResponse=await fetch(base+"/auth/login",{
    method:"POST",
    headers:{"Content-Type":"application/json","Origin":authOrigin},
    body:JSON.stringify({organizationSlug:slug,login:"admin",password})
  });
  assert.equal(cookieLoginResponse.status,200,"login creates a refresh session");
  const initialSetCookie=cookieLoginResponse.headers.get("set-cookie")||"";
  const initialCookie=initialSetCookie.split(";")[0];
  assert.match(initialCookie,/^sf_refresh=/,"refresh token is stored in its own cookie");
  assert.match(initialSetCookie,/HttpOnly/i,"refresh cookie is inaccessible to browser JavaScript");
  assert.match(initialSetCookie,/SameSite=Lax/i,"refresh cookie uses SameSite=Lax");
  assert.match(initialSetCookie,/Path=\/api\/auth/i,"refresh cookie is scoped to authentication endpoints");
  const accessClaims=JSON.parse(Buffer.from(login.token.split(".")[1],"base64url").toString("utf8"));
  assert.ok(accessClaims.exp-accessClaims.iat<=900,"access JWT is short-lived");

  const refreshResponse=await fetch(base+"/auth/refresh",{
    method:"POST",headers:{Origin:authOrigin,Cookie:initialCookie}
  });
  assert.equal(refreshResponse.status,200,"active refresh token issues a new access token");
  const refreshed=await refreshResponse.json();
  assert.ok(refreshed.token);
  const rotatedSetCookie=refreshResponse.headers.get("set-cookie")||"";
  const rotatedCookie=rotatedSetCookie.split(";")[0];
  assert.match(rotatedCookie,/^sf_refresh=/);
  assert.notEqual(rotatedCookie,initialCookie,"refresh token rotates after use");
  const replayResponse=await fetch(base+"/auth/refresh",{
    method:"POST",headers:{Origin:authOrigin,Cookie:initialCookie}
  });
  assert.equal(replayResponse.status,409,"a previously rotated refresh token cannot be reused");
  assert.equal((await call("/auth/me",{token:refreshed.token})).role,"admin");

  const logoutResponse=await fetch(base+"/auth/logout",{
    method:"POST",headers:{Origin:authOrigin,Cookie:rotatedCookie}
  });
  assert.equal(logoutResponse.status,200,"logout revokes the active refresh token");
  const afterLogout=await fetch(base+"/auth/refresh",{
    method:"POST",headers:{Origin:authOrigin,Cookie:rotatedCookie}
  });
  assert.equal(afterLogout.status,401,"a logged-out refresh token cannot create a new session");
  for(let attempt=0;attempt<10;attempt++){
    const response=await fetch(base+"/auth/login",{method:"POST",headers:{"Content-Type":"application/json","X-Forwarded-For":"198.51.100.40"},body:JSON.stringify({organizationSlug:slug,login:"admin",password:"incorrect-password"})});
    assert.equal(response.status,401,"failed login attempts are counted for the originating client IP");
  }
  const blockedClient=await fetch(base+"/auth/login",{method:"POST",headers:{"Content-Type":"application/json","X-Forwarded-For":"198.51.100.40"},body:JSON.stringify({organizationSlug:slug,login:"admin",password})});
  assert.equal(blockedClient.status,429,"the rate limit blocks the client after ten attempts");
  const independentClient=await fetch(base+"/auth/login",{method:"POST",headers:{"Content-Type":"application/json","X-Forwarded-For":"198.51.100.41"},body:JSON.stringify({organizationSlug:slug,login:"admin",password})});
  assert.equal(independentClient.status,200,"a different client IP has an independent login rate limit");
  const me=await call("/auth/me",{token:login.token});
  assert.equal(me.role,"admin");
  assert.equal(me.login,"admin");
  await call("/users/"+initialized.user.id+"/active",{method:"PATCH",token:login.token,expected:400,body:{isActive:false}});
  await call("/users/"+initialized.user.id+"/permissions",{method:"PATCH",token:login.token,expected:400,body:{role:"manager",permissions:{}}});

  const pushQueueDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    const queuedSystemNotification=await pushQueueDb.query(
      "INSERT INTO notifications(organization_id,user_id,title,body,entity_type) VALUES($1,$2,'Тестовое событие','Тест','system') RETURNING id,category",
      [initialized.organization.id,login.user.id]
    );
    assert.equal(queuedSystemNotification.rows[0].category,"system","new system notifications receive the system push category");
    const queuedSystemEvent=await pushQueueDb.query("SELECT notification_id FROM push_delivery_queue WHERE notification_id=$1",[queuedSystemNotification.rows[0].id]);
    assert.equal(queuedSystemEvent.rowCount,1,"notification inserts are atomically added to the push delivery queue");
    const assignedTicketNotification=await pushQueueDb.query(
      "INSERT INTO notifications(organization_id,user_id,title,body,entity_type) VALUES($1,$2,'Назначена заявка','Тест','ticket') RETURNING id,category",
      [initialized.organization.id,login.user.id]
    );
    assert.equal(assignedTicketNotification.rows[0].category,"ticket_assigned","ticket assignment events map to their personal notification preference");
  }finally{await pushQueueDb.end();}

  const pushConfig=await call("/push/config",{token:login.token});
  assert.equal(pushConfig.enabled,false,"push delivery remains disabled until VAPID keys are configured");
  assert.equal(pushConfig.publicKey,null,"the public VAPID key is not exposed when push is not configured");
  const emptyPushSubscriptions=await call("/push/subscriptions",{token:login.token});
  assert.deepEqual(emptyPushSubscriptions.items,[],"a user starts with no registered push devices");
  await call("/push/subscriptions",{method:"POST",token:login.token,expected:503,body:{}});
  await call("/push/subscriptions/00000000-0000-4000-8000-000000000000",{method:"DELETE",token:login.token,expected:404});

  const defaultNotificationPreferences=await call("/notifications/preferences",{token:login.token});
  assert.equal(defaultNotificationPreferences.preferences.ticket_assigned,true,"notification categories are enabled by default");
  assert.equal(defaultNotificationPreferences.preferences.procurement,true,"procurement notifications are enabled by default");
  const savedNotificationPreferences={...defaultNotificationPreferences.preferences,ticket_comments:false,procurement:false};
  const updatedNotificationPreferences=await call("/notifications/preferences",{method:"PUT",token:login.token,body:{preferences:savedNotificationPreferences}});
  assert.equal(updatedNotificationPreferences.preferences.ticket_comments,false,"a user can disable a notification category");
  assert.equal((await call("/notifications/preferences",{token:login.token})).preferences.procurement,false,"notification preferences persist between requests");
  await call("/notifications/preferences",{method:"PUT",token:login.token,expected:400,body:{preferences:{ticket_comments:"off"}}});
  const settings=await call("/settings",{token:login.token});
  assert.equal(settings.modules.reports,false);
  await call("/maintenance/plans",{token:login.token,expected:404});
  await call("/settings/modules",{method:"PATCH",token:login.token,body:{modules:{maintenance:true}}});
  await call("/reports/summary",{token:login.token,expected:404});
  await call("/settings/modules",{method:"PATCH",token:login.token,body:{modules:{reports:true,procurement:false,maintenance:true}}});
  await call("/reports/summary",{token:login.token});
  await call("/procurement",{token:login.token,expected:404});
  await call("/settings/modules",{method:"PATCH",token:login.token,body:{modules:{reports:false,procurement:true,maintenance:true}}});
  const moduleHistoryDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    const moduleHistory=await moduleHistoryDb.query(
      "SELECT details FROM activity_log WHERE organization_id=$1 AND action='organization.modules_updated' ORDER BY created_at DESC LIMIT 1",
      [initialized.organization.id]
    );
    assert.equal(moduleHistory.rowCount,1,"module updates are recorded in the activity history");
    assert.equal(moduleHistory.rows[0].details.modules.reports,false,"the activity record stores the committed module settings");
    assert.equal(moduleHistory.rows[0].details.modules.procurement,true,"the activity record reflects the final module state");
  }finally{await moduleHistoryDb.end();}

  const object=await call("/objects",{method:"POST",token:login.token,expected:201,body:{
    name:"CI test object",address:"Test street 1",notes:"Smoke test"
  }});
  assert.ok(object.id);

  const publicCustomer=await call("/customers",{method:"POST",token:login.token,expected:201,body:{name:"CI public request customer"}});
  await call("/objects/"+object.id,{method:"PATCH",token:login.token,body:{
    name:object.name,address:object.address,notes:"Private internal note",publicDescription:"Главный вход со стороны спортивной площадки.",
    customerId:publicCustomer.id,responsibleIds:[]
  }});
  const publicContract=await call("/contracts",{method:"POST",token:login.token,expected:201,body:{
    customerId:publicCustomer.id,contractNumber:"CI-PUBLIC-001",startDate:new Date().toISOString().slice(0,10),endDate:"2099-12-31",objectIds:[object.id]
  }});
  await call("/settings/qr",{method:"PATCH",token:login.token,body:{enabled:true}});
  const emptyPublicLink=await call("/objects/"+object.id+"/public-link",{token:login.token});
  assert.equal(emptyPublicLink.token,null,"new object does not expose a public link until one is created");
  const createdPublicLink=await call("/objects/"+object.id+"/public-link",{method:"POST",token:login.token,expected:201});
  assert.match(createdPublicLink.token,/^[A-Za-z0-9_-]{40,60}$/,"public link uses a long random opaque token");
  const stablePublicLink=await call("/objects/"+object.id+"/public-link",{token:login.token});
  assert.equal(stablePublicLink.token,createdPublicLink.token,"reopening an object returns the same permanent public link");
  const rotatedPublicLink=await call("/objects/"+object.id+"/public-link/rotate",{method:"POST",token:login.token});
  assert.notEqual(rotatedPublicLink.token,createdPublicLink.token,"link rotation creates a new token");
  await call("/public/requests/"+createdPublicLink.token,{expected:404});
  const activePublicToken=rotatedPublicLink.token;
  const publicInfo=await call("/public/requests/"+activePublicToken);
  assert.equal(publicInfo.object.name,object.name,"public link resolves to its exact object");
  assert.equal(publicInfo.object.description,"Главный вход со стороны спортивной площадки.","public page shows only the explicit public description");
  assert.equal(publicInfo.contractActive,true,"public form is active while an object-mapped contract is active");
  assert.equal(JSON.stringify(publicInfo).includes("Private internal note"),false,"internal object notes are never exposed publicly");
  assert.equal(JSON.stringify(publicInfo).includes("responsibles"),false,"internal responsible contact lists are never exposed publicly");
  const publicTicket=await call("/public/requests/"+activePublicToken,{method:"POST",expected:201,body:{
    requesterName:"CI Public Applicant",requesterPhone:"+37120000000",description:"Не работает освещение у главного входа.",
    reportedPriority:"high",occurredOn:new Date().toISOString().slice(0,10)
  }});
  const publicTicketDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  let publicTicketId=null;
  try{
    const savedPublicTicket=await publicTicketDb.query(
      "SELECT id,source,priority,reported_priority,priority_review_status,requester_name,requester_phone,occurred_on FROM tickets WHERE organization_id=$1 AND number=$2",
      [initialized.organization.id,publicTicket.number]
    );
    publicTicketId=savedPublicTicket.rows[0].id;
    assert.equal(savedPublicTicket.rows[0].source,"public","public submissions are marked as public source");
    assert.equal(savedPublicTicket.rows[0].priority,"normal","a public high urgency report does not automatically become internal high priority");
    assert.equal(savedPublicTicket.rows[0].reported_priority,"high","the applicant's reported urgency is preserved separately");
    assert.equal(savedPublicTicket.rows[0].priority_review_status,"pending","high public urgency requires dispatcher review");
    assert.equal(savedPublicTicket.rows[0].requester_name,"CI Public Applicant","public requester name is saved to the regular ticket");
    assert.equal(savedPublicTicket.rows[0].requester_phone,"+37120000000","public requester phone is saved to the regular ticket");
  }finally{await publicTicketDb.end();}
  assert.ok(publicTicketId,"public ticket id is available for dispatcher review");
  await call("/tickets/"+publicTicketId+"/priority-review",{method:"PATCH",token:login.token,expected:400,body:{priority:"low"}});
  await call("/tickets/"+publicTicketId+"/priority-review",{method:"PATCH",token:login.token,body:{
    priority:"low",reason:"Проверка показала, что неисправность не влияет на безопасность."
  }});
  const priorityReviewDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    const reviewed=await priorityReviewDb.query(
      "SELECT priority,priority_review_status,priority_reviewed_by,priority_reviewed_at,priority_review_reason FROM tickets WHERE id=$1",
      [publicTicketId]
    );
    assert.equal(reviewed.rows[0].priority,"low","dispatcher can lower an applicant-reported high priority after review");
    assert.equal(reviewed.rows[0].priority_review_status,"changed","a changed applicant priority is marked as changed");
    assert.equal(reviewed.rows[0].priority_reviewed_by,initialized.user.id,"priority review records the dispatcher");
    assert.ok(reviewed.rows[0].priority_reviewed_at,"priority review records its timestamp");
    assert.match(reviewed.rows[0].priority_review_reason,/не влияет на безопасность/,"priority review requires and stores a reason");
  }finally{await priorityReviewDb.end();}
  await call("/contracts/"+publicContract.id+"/terminate",{method:"POST",token:login.token,body:{terminatedAt:new Date().toISOString().slice(0,10),reason:"CI public QR contract expiry"}});
  const expiredPublicInfo=await call("/public/requests/"+activePublicToken);
  assert.equal(expiredPublicInfo.contractActive,false,"public page indicates the end of object service contract");
  await call("/public/requests/"+activePublicToken,{method:"POST",token:login.token,expected:409,body:{
    requesterName:"CI Public Applicant",requesterPhone:"+37120000000",description:"Повторная заявка после окончания договора.",
    reportedPriority:"normal",occurredOn:new Date().toISOString().slice(0,10)
  }});
  await call("/objects/"+object.id+"/public-link",{method:"DELETE",token:login.token});
  await call("/public/requests/"+activePublicToken,{expected:404});
  await call("/settings/qr",{method:"PATCH",token:login.token,body:{enabled:false}});
  await call("/public/requests/"+activePublicToken,{expected:404});
  const objectCreationAuditDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    const objectCreationAudit=await objectCreationAuditDb.query(
      "SELECT actor_id,details FROM activity_log WHERE organization_id=$1 AND action='object.created' AND entity_id=$2 ORDER BY created_at DESC LIMIT 1",
      [initialized.organization.id,object.id]
    );
    assert.equal(objectCreationAudit.rowCount,1,"object creation is recorded in the activity history");
    assert.equal(objectCreationAudit.rows[0].actor_id,login.user.id,"object creation history records the acting administrator");
    assert.equal(objectCreationAudit.rows[0].details.name,object.name,"object creation history records the object name");
    const objectCreationNotification=await objectCreationAuditDb.query(
      "SELECT id FROM notifications WHERE organization_id=$1 AND entity_type='object' AND entity_id=$2 AND title='Добавлен новый объект' LIMIT 1",
      [initialized.organization.id,object.id]
    );
    assert.equal(objectCreationNotification.rowCount,1,"object creation notification is saved with the new object");
  }finally{await objectCreationAuditDb.end();}
  const objectComment=await call("/objects/"+object.id+"/comments",{method:"POST",token:login.token,expected:201,body:{body:"Object comment smoke test"}});
  assert.equal(objectComment.body,"Object comment smoke test");
  const objectCommentActivity=await call("/objects/"+object.id+"/activity",{token:login.token});
  assert.ok(objectCommentActivity.items.some(item=>item.action==="object.comment"&&item.body==="Object comment smoke test"),"object comments appear in the object activity timeline");

  const availabilityManagerInvite=await call("/users/invitations",{method:"POST",token:login.token,expected:201,body:{email:"availability-manager@example.invalid",fullName:"Availability Manager",profession:"Инженер",role:"manager"}});
  const availabilityManagerToken=new URL("http://serviceflow.local"+availabilityManagerInvite.invitePath).searchParams.get("token");
  const availabilityManagerAccepted=await call("/users/accept-invitation",{method:"POST",expected:201,body:{token:availabilityManagerToken,login:"availabilitymanager",password:"x"}});
  const availabilityManager=await call("/auth/me",{token:availabilityManagerAccepted.token});
  assert.equal(availabilityManager.permissions["team.availability.manage"],true,"manager receives permission to manage team availability");
  assert.equal(availabilityManager.permissions["tickets.report_any"],true,"manager receives permission to report on colleague tickets by default");
  assert.equal(availabilityManager.permissions["procurement.view_all"],true,"manager receives team procurement visibility by default");
  assert.equal(availabilityManager.permissions["tickets.view_all"],true,"manager receives team-wide ticket visibility by default");
  const invitedManagerProfile=(await call("/users",{token:login.token})).items.find(item=>item.id===availabilityManager.id);
  assert.equal(invitedManagerProfile.profession,"Инженер","profession is saved from invitation and attached to organization membership");
  await call("/users/"+availabilityManager.id+"/profile",{method:"PATCH",token:login.token,body:{fullName:"Availability Manager",profession:"Инженер по эксплуатации"}});
  const updatedManagerProfile=(await call("/users",{token:login.token})).items.find(item=>item.id===availabilityManager.id);
  assert.equal(updatedManagerProfile.profession,"Инженер по эксплуатации","profession can be updated in employee profile");
  await call("/team/availability",{method:"POST",token:availabilityManagerAccepted.token,body:{targetUserId:initialized.user.id,status:"busy",reason:"Работа на другом объекте",objectId:object.id,availableUntil:new Date(Date.now()+60*60*1000).toISOString()}});
  const workloadWithAvailability=await call("/team/workload",{token:login.token});
  const adminWorkload=workloadWithAvailability.items.find(person=>person.id===initialized.user.id);
  assert.equal(adminWorkload.availability_status,"busy","manager can mark another employee as busy");
  assert.equal(adminWorkload.availability_object_name,"CI test object","availability can be associated with an organization object");
  await call("/team/availability",{method:"POST",token:login.token,body:{status:"available"}});
  const workloadAfterAvailabilityReset=await call("/team/workload",{token:login.token});
  assert.equal(workloadAfterAvailabilityReset.items.find(person=>person.id===initialized.user.id).availability_status,"available","employee can clear their own availability status");

  const absenceStart=new Date().toISOString().slice(0,10);
  const absenceEnd=new Date(Date.now()+2*86400000).toISOString().slice(0,10);
  const absenceRequest=await call("/team/absences",{method:"POST",token:login.token,expected:201,body:{type:"vacation",startsOn:absenceStart,endsOn:absenceEnd,note:"Ежегодный отпуск"}});
  assert.equal(absenceRequest.status,"pending","employee vacation request waits for manager approval");
  await call("/team/absences",{method:"POST",token:login.token,expected:409,body:{type:"day_off",startsOn:absenceStart,endsOn:absenceEnd}});
  const managerAbsences=await call("/team/absences",{token:availabilityManagerAccepted.token});
  assert.ok(managerAbsences.items.some(item=>item.id===absenceRequest.id),"manager can see team absence requests");
  await call("/team/absences/"+absenceRequest.id+"/review",{method:"POST",token:availabilityManagerAccepted.token,expected:200,body:{decision:"approve",reason:"Согласовано"}});
  const workloadDuringAbsence=await call("/team/workload",{token:login.token});
  const adminDuringAbsence=workloadDuringAbsence.items.find(person=>person.id===initialized.user.id);
  assert.equal(adminDuringAbsence.availability_status,"unavailable","approved absence makes employee unavailable for the selected period");
  assert.equal(adminDuringAbsence.availability_reason,"Отпуск","team sees the absence category without private medical details");
  const managerCancelledAbsence=await call("/team/absences/"+absenceRequest.id+"/cancel",{method:"POST",token:availabilityManagerAccepted.token,expected:200});
  assert.equal(managerCancelledAbsence.cancelled,true,"manager with team availability permission can cancel a team absence");
  const workloadAfterAbsence=await call("/team/workload",{token:login.token});
  assert.equal(workloadAfterAbsence.items.find(person=>person.id===initialized.user.id).availability_status,"available","cancelling an absence restores the previous availability");
  const sickLeave=await call("/team/absences",{method:"POST",token:login.token,expected:201,body:{type:"sick_leave",startsOn:absenceStart,endsOn:absenceEnd,note:"private medical note"}});
  assert.equal(sickLeave.status,"approved","sick leave immediately marks the employee unavailable without waiting for approval");
  assert.equal(sickLeave.note,"","medical details are not stored or returned in absence records");
  await call("/team/absences/"+sickLeave.id+"/cancel",{method:"POST",token:login.token,expected:200});

  await call("/maintenance/plans",{method:"POST",token:login.token,expected:400,body:{
    objectId:object.id,title:"Invalid calendar date",intervalDays:30,nextDueAt:"2027-02-30"
  }});
  const maintenancePlan=await call("/maintenance/plans",{method:"POST",token:login.token,expected:201,body:{
    objectId:object.id,title:"Quarterly alarm inspection",description:"Inspect alarm system and test sensors",intervalDays:90,
    nextDueAt:"2027-01-15"
  }});
  assert.equal(maintenancePlan.interval_days,90);
  const maintenanceUpdated=await call("/maintenance/plans/"+maintenancePlan.id,{method:"PATCH",token:login.token,body:{description:"Updated during smoke test"}});
  assert.equal(maintenanceUpdated.description,"Updated during smoke test","maintenance plan updates are persisted");
  const maintenanceActivity=await call("/objects/"+object.id+"/activity",{token:login.token});
  assert.ok(maintenanceActivity.items.some(item=>item.action==="maintenance.plan_updated"&&item.details?.planId===maintenancePlan.id),"maintenance plan edits appear in object activity history");
  await call("/maintenance/plans/"+maintenancePlan.id,{method:"PATCH",token:login.token,expected:400,body:{nextDueAt:"2027-02-30"}});
  await call("/maintenance/plans/"+maintenancePlan.id+"/complete",{method:"POST",token:login.token,expected:400,body:{workDone:"Invalid date regression",nextDueAt:"2027-02-30"}});
  const maintenanceList=await call("/maintenance/plans",{token:login.token});
  assert.ok(maintenanceList.items.some(item=>item.id===maintenancePlan.id),"maintenance plan appears in schedule");
  const maintenanceCompletion=await call("/maintenance/plans/"+maintenancePlan.id+"/complete",{method:"POST",token:login.token,expected:201,body:{
    findings:"All sensors operational",workDone:"Inspected panel and tested all sensors",nextDueAt:"2027-04-15"
  }});
  assert.equal(String(maintenanceCompletion.nextDueAt).slice(0,10),"2027-04-15");
  const maintenanceVisits=await call("/maintenance/plans/"+maintenancePlan.id+"/visits",{token:login.token});
  assert.equal(maintenanceVisits.items.length,1,"completed maintenance visit is recorded");
  await call("/maintenance/plans/"+maintenancePlan.id,{method:"PATCH",token:login.token,body:{isActive:false}});
  await call("/maintenance/plans/"+maintenancePlan.id+"/complete",{method:"POST",token:login.token,expected:404,body:{workDone:"Should not be accepted"}});
  await call("/maintenance/plans/"+maintenancePlan.id,{method:"PATCH",token:login.token,body:{isActive:true}});

  const uploadForm=new FormData();
  uploadForm.append("file",new Blob(["ServiceFlow document upload smoke test"],{type:"text/plain"}),"service-notes.txt");
  const uploadResponse=await fetch(base+`/objects/${object.id}/documents`,{
    method:"POST",headers:{Authorization:`Bearer ${login.token}`},body:uploadForm
  });
  const uploaded=await uploadResponse.json();
  assert.equal(uploadResponse.status,201,`document upload failed: ${JSON.stringify(uploaded)}`);
  assert.equal(uploaded.original_name,"service-notes.txt");
  assert.equal(uploaded.content_type,"text/plain");
  const documents=await call(`/objects/${object.id}/documents`,{token:login.token});
  assert.ok(documents.items.some(item=>item.id===uploaded.id),"uploaded document appears in object document list");
  const download=await fetch(base+`/objects/${object.id}/documents/${uploaded.id}/download`,{
    headers:{Authorization:`Bearer ${login.token}`}
  });
  assert.equal(download.status,200,"document download succeeds");
  assert.equal(await download.text(),"ServiceFlow document upload smoke test","downloaded file contents match upload");
  // Verify a database path that resolves outside the upload root is rejected before file access.
  const pathGuardDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    const originalStorage=await pathGuardDb.query("SELECT storage_key FROM object_documents WHERE id=$1",[uploaded.id]);
    assert.equal(originalStorage.rowCount,1,"uploaded document storage path exists");
    const outsideStorage=[ "..", "serviceflow-path-guard-test" ].join("/");
    await pathGuardDb.query("UPDATE object_documents SET storage_key=$1 WHERE id=$2",[outsideStorage,uploaded.id]);
    const traversalDownload=await fetch(base+`/objects/${object.id}/documents/${uploaded.id}/download`,{
      headers:{Authorization:`Bearer ${login.token}`}
    });
    assert.equal(traversalDownload.status,400,"document download rejects a storage path outside the upload root");
    await pathGuardDb.query("UPDATE object_documents SET storage_key=$1 WHERE id=$2",[originalStorage.rows[0].storage_key,uploaded.id]);
  }finally{
    await pathGuardDb.end();
  }
  const invalidForm=new FormData();
  invalidForm.append("file",new Blob(["not allowed"],{type:"application/octet-stream"}),"payload.exe");
  const invalidUpload=await fetch(base+`/objects/${object.id}/documents`,{
    method:"POST",headers:{Authorization:`Bearer ${login.token}`},body:invalidForm
  });
  assert.equal(invalidUpload.status,400,"unsupported document type is rejected");
  const spoofedForm=new FormData();
  spoofedForm.append("file",new Blob(["this is not a PDF"],{type:"application/pdf"}),"spoofed.pdf");
  const spoofedUpload=await fetch(base+`/objects/${object.id}/documents`,{
    method:"POST",headers:{Authorization:`Bearer ${login.token}`},body:spoofedForm
  });
  assert.equal(spoofedUpload.status,400,"file content that does not match its extension and MIME type is rejected");
  const oversizedForm=new FormData();
  oversizedForm.append("file",new Blob([new Uint8Array(10*1024*1024+1)],{type:"text/plain"}),"oversized.txt");
  const oversizedUpload=await fetch(base+`/objects/${object.id}/documents`,{
    method:"POST",headers:{Authorization:`Bearer ${login.token}`},body:oversizedForm
  });
  assert.equal(oversizedUpload.status,413,"API rejects documents larger than 10 MiB");
  const documentsAfterRejectedUpload=await call(`/objects/${object.id}/documents`,{token:login.token});
  assert.equal(documentsAfterRejectedUpload.items.some(item=>item.original_name==="oversized.txt"),false,"oversized upload is not recorded");
  const deletedDocument=await call(`/objects/${object.id}/documents/${uploaded.id}`,{method:"DELETE",token:login.token});
  assert.equal(deletedDocument.trashed,true,"deleted document is moved to the recycle bin");
  await call(`/objects/${object.id}/documents/${uploaded.id}/download`,{token:login.token,expected:404});
  const documentsAfterDelete=await call(`/objects/${object.id}/documents`,{token:login.token});
  assert.equal(documentsAfterDelete.items.some(item=>item.id===uploaded.id),false,"deleted document is absent from object list");
  const storedFilesAfterDelete=await fs.readdir(`${uploadRoot}/${initialized.organization.id}/${object.id}`);
  assert.equal(storedFilesAfterDelete.length,1,"soft-deleted document remains on disk while it is in the recycle bin");
  const trashAfterDocumentDelete=await call("/trash",{token:login.token});
  const trashedDocument=trashAfterDocumentDelete.items.find(item=>item.entity_type==="object_document"&&item.entity_id===uploaded.id);
  assert.ok(trashedDocument,"deleted document appears in the recycle bin");
  await call(`/trash/${trashedDocument.id}/restore`,{method:"POST",token:login.token});
  const documentsAfterRestore=await call(`/objects/${object.id}/documents`,{token:login.token});
  assert.equal(documentsAfterRestore.items.some(item=>item.id===uploaded.id),true,"restored document returns to the object list");
  const restoredDownload=await fetch(base+`/objects/${object.id}/documents/${uploaded.id}/download`,{headers:{Authorization:`Bearer ${login.token}`}});
  assert.equal(restoredDownload.status,200,"restored document can be downloaded again");

  const transactionProbeTitle="CI transaction rollback probe";
  const transactionDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await transactionDb.query("CREATE OR REPLACE FUNCTION serviceflow_ci_fail_ticket_activity() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN IF NEW.action = ''ticket.created'' THEN RAISE EXCEPTION ''intentional CI transaction rollback probe''; END IF; RETURN NEW; END;'");
    await transactionDb.query("CREATE TRIGGER serviceflow_ci_fail_ticket_activity BEFORE INSERT ON activity_log FOR EACH ROW EXECUTE FUNCTION serviceflow_ci_fail_ticket_activity()");
    await call("/tickets",{method:"POST",token:login.token,expected:500,body:{
      title:transactionProbeTitle,description:"This insert must roll back",objectId:object.id,priority:"normal"
    }});
    const rolledBack=await transactionDb.query("SELECT count(*)::int AS count FROM tickets WHERE organization_id=$1 AND title=$2",[initialized.organization.id,transactionProbeTitle]);
    assert.equal(rolledBack.rows[0].count,0,"ticket row is rolled back when activity history insertion fails");
  }finally{
    await transactionDb.query("DROP TRIGGER IF EXISTS serviceflow_ci_fail_ticket_activity ON activity_log");
    await transactionDb.query("DROP FUNCTION IF EXISTS serviceflow_ci_fail_ticket_activity()");
    await transactionDb.end();
  }
  const ticket=await call("/tickets",{method:"POST",token:login.token,expected:201,body:{
    title:"CI test ticket",description:"Verify ticket creation",objectId:object.id,priority:"normal"
  }});
  assert.ok(ticket.id);
  const commentRollbackBody="Ticket comment must roll back with failed activity";
  const commentRollbackDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await commentRollbackDb.query("CREATE OR REPLACE FUNCTION serviceflow_ci_fail_ticket_comment_activity() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN IF NEW.action = ''ticket.comment_added'' THEN RAISE EXCEPTION ''intentional CI comment transaction rollback probe''; END IF; RETURN NEW; END;'");
    await commentRollbackDb.query("CREATE TRIGGER serviceflow_ci_fail_ticket_comment_activity BEFORE INSERT ON activity_log FOR EACH ROW EXECUTE FUNCTION serviceflow_ci_fail_ticket_comment_activity()");
    await call(`/tickets/${ticket.id}/comments`,{method:"POST",token:login.token,expected:500,body:{body:commentRollbackBody}});
    const rolledBackComment=await commentRollbackDb.query(
      "SELECT count(*)::int AS count FROM ticket_comments WHERE organization_id=$1 AND ticket_id=$2 AND body=$3",
      [initialized.organization.id,ticket.id,commentRollbackBody]
    );
    assert.equal(rolledBackComment.rows[0].count,0,"ticket comment is rolled back when activity history insertion fails");
    const rolledBackNotification=await commentRollbackDb.query(
      "SELECT count(*)::int AS count FROM notifications WHERE organization_id=$1 AND entity_type='ticket' AND entity_id=$2 AND body=$3",
      [initialized.organization.id,ticket.id,commentRollbackBody]
    );
    assert.equal(rolledBackNotification.rows[0].count,0,"ticket comment notification is rolled back with the failed comment");
  }finally{
    await commentRollbackDb.query("DROP TRIGGER IF EXISTS serviceflow_ci_fail_ticket_comment_activity ON activity_log");
    await commentRollbackDb.query("DROP FUNCTION IF EXISTS serviceflow_ci_fail_ticket_comment_activity()");
    await commentRollbackDb.end();
  }
  const ticketComment=await call(`/tickets/${ticket.id}/comments`,{method:"POST",token:login.token,expected:201,body:{body:"Ticket comment activity smoke test"}});
  assert.equal(ticketComment.body,"Ticket comment activity smoke test");
  const ticketCommentAuditDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    const commentAudit=await ticketCommentAuditDb.query(
      "SELECT actor_id,details FROM activity_log WHERE organization_id=$1 AND entity_type='ticket' AND entity_id=$2 AND action='ticket.comment_added' ORDER BY created_at DESC LIMIT 1",
      [initialized.organization.id,ticket.id]
    );
    assert.equal(commentAudit.rowCount,1,"ticket comments are recorded in the activity history");
    assert.equal(commentAudit.rows[0].actor_id,login.user.id,"ticket comment history records its author");
    assert.equal(commentAudit.rows[0].details.commentId,ticketComment.id,"ticket comment history references the created comment");
    const commentNotification=await ticketCommentAuditDb.query(
      "SELECT id FROM notifications WHERE organization_id=$1 AND entity_type='ticket' AND entity_id=$2 AND title='Новое сообщение по заявке' LIMIT 1",
      [initialized.organization.id,ticket.id]
    );
    assert.equal(commentNotification.rowCount,1,"ticket comment notification is saved with the comment and history");
  }finally{await ticketCommentAuditDb.end();}
  const pushIntegrationDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    const endpoint="https://fcm.googleapis.com/fcm/send/serviceflow-ci-"+randomUUID();
    const subscription=await pushIntegrationDb.query(
      `INSERT INTO push_subscriptions(organization_id,user_id,endpoint,p256dh,auth,device_label)
       VALUES($1,$2,$3,$4,$5,'CI mock device') RETURNING id`,
      [initialized.organization.id,login.user.id,endpoint,Buffer.alloc(65,7).toString("base64url"),Buffer.alloc(16,8).toString("base64url")]
    );
    const pushNotification=await pushIntegrationDb.query(
      `INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id)
       VALUES($1,NULL,'PRIVATE CI ticket title','Private ticket details','ticket',$2) RETURNING id`,
      [initialized.organization.id,ticket.id]
    );
    let sentPayload="";
    const mockPushSender={
      setVapidDetails(){},
      async sendNotification(_subscription,payload){sentPayload=payload;}
    };
    const pushWorker=createPushDeliveryWorker({
      database:pushIntegrationDb,sender:mockPushSender,
      env:{VAPID_PUBLIC_KEY:"mock-public",VAPID_PRIVATE_KEY:"mock-private",VAPID_SUBJECT:"mailto:ci@example.com"},
      logger:{error(){}}
    });
    await pushWorker.processNotification(pushNotification.rows[0].id);
    assert.ok(sentPayload,"push worker sends an eligible notification through the mock sender");
    assert.equal(sentPayload.includes("PRIVATE CI ticket title"),false,"push payload does not expose notification titles");
    assert.equal(sentPayload.includes("Private ticket details"),false,"push payload does not expose notification bodies");
    const delivered=await pushIntegrationDb.query(
      "SELECT status FROM push_notification_deliveries WHERE notification_id=$1 AND subscription_id=$2",
      [pushNotification.rows[0].id,subscription.rows[0].id]
    );
    assert.equal(delivered.rows[0]?.status,"sent","eligible push delivery is persisted as sent");
    await pushIntegrationDb.query("DELETE FROM push_subscriptions WHERE id=$1",[subscription.rows[0].id]);
    await pushWorker.stop();
  }finally{await pushIntegrationDb.end();}
  const ticketHistory=await call(`/tickets/${ticket.id}/history`,{token:login.token});
  assert.ok(ticketHistory.items.some(event=>event.action==="ticket.created"&&event.actor_name==="Администратор"),"ticket history shows who created it");

  const invitationOne=await call("/users/invitations",{method:"POST",token:login.token,expected:201,body:{fullName:"CI Worker One",role:"employee"}});
  const invitationTwo=await call("/users/invitations",{method:"POST",token:login.token,expected:201,body:{fullName:"CI Worker Two",role:"employee"}});
  const workerOne=await call("/users/accept-invitation",{method:"POST",expected:201,body:{token:invitationOne.invitePath.split("token=")[1],login:"ci-worker-one",password:"x"}});
  const invitationAuditDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    const createdEvent=await invitationAuditDb.query(
      "SELECT actor_id,details FROM activity_log WHERE organization_id=$1 AND action='user.invitation_created' AND entity_id=$2",
      [initialized.organization.id,invitationOne.id]
    );
    assert.equal(createdEvent.rowCount,1,"creating an invitation is recorded in the activity history");
    assert.equal(createdEvent.rows[0].actor_id,initialized.user.id,"the invitation history identifies its creator");
    assert.equal(createdEvent.rows[0].details.fullName,"CI Worker One","the invitation history records the invited employee");
    const acceptedEvent=await invitationAuditDb.query(
      "SELECT actor_id,entity_id,details FROM activity_log WHERE organization_id=$1 AND action='user.invitation_accepted' AND details->>'invitationId'=$2",
      [initialized.organization.id,invitationOne.id]
    );
    assert.equal(acceptedEvent.rowCount,1,"accepting an invitation is recorded in the activity history");
    assert.equal(acceptedEvent.rows[0].actor_id,workerOne.user.id,"the acceptance history identifies the new account");
    assert.equal(acceptedEvent.rows[0].entity_id,workerOne.user.id,"the acceptance event is linked to the created employee");
  }finally{await invitationAuditDb.end();}
  const workerTwo=await call("/users/accept-invitation",{method:"POST",expected:201,body:{token:invitationTwo.invitePath.split("token=")[1],login:"ci-worker-two",password:"x"}});

  const createdTeam=await call("/team/teams",{method:"POST",token:login.token,expected:201,body:{
    name:"CI Maintenance Team",description:"Team management smoke test",memberIds:[workerOne.user.id,workerTwo.user.id]
  }});
  assert.equal(createdTeam.members.length,2,"admin can create a team with multiple active employees");
  assert.deepEqual(createdTeam.members.map(member=>member.id).sort(),[workerOne.user.id,workerTwo.user.id].sort(),"team membership is stored for the selected employees");
  await call("/team/teams",{method:"POST",token:login.token,expected:409,body:{
    name:"ci maintenance team",description:"Duplicate name must be rejected",memberIds:[workerOne.user.id]
  }});
  const visibleTeams=await call("/team/teams",{token:login.token});
  assert.ok(visibleTeams.items.some(team=>team.id===createdTeam.id),"admin can list active teams");
  await call("/team/teams",{token:workerOne.token,expected:403});
  const updatedTeam=await call("/team/teams/"+createdTeam.id,{method:"PATCH",token:login.token,body:{
    name:"CI Response Team",memberIds:[workerOne.user.id]
  }});
  assert.equal(updatedTeam.name,"CI Response Team","admin can rename a team");
  assert.deepEqual(updatedTeam.members.map(member=>member.id),[workerOne.user.id],"admin can change the team member list");
  await call("/team/teams/"+createdTeam.id,{method:"DELETE",token:login.token});
  const activeTeams=await call("/team/teams",{token:login.token});
  assert.equal(activeTeams.items.some(team=>team.id===createdTeam.id),false,"archived teams are hidden from the active list");
  const archivedTeams=await call("/team/teams?includeInactive=1",{token:login.token});
  assert.equal(archivedTeams.items.find(team=>team.id===createdTeam.id)?.is_active,false,"admin can inspect archived teams without deleting their history");
  const restoredTeam=await call("/team/teams/"+createdTeam.id,{method:"PATCH",token:login.token,body:{isActive:true}});
  assert.equal(restoredTeam.is_active,true,"admin can restore an archived team");
  assert.equal(restoredTeam.members.length,0,"restored teams require an explicit review of their current membership");
  const restoredTeams=await call("/team/teams",{token:login.token});
  assert.ok(restoredTeams.items.some(team=>team.id===createdTeam.id),"restored team returns to the active team list");

  const rootFolder=await call("/organization/folders",{method:"POST",token:login.token,expected:201,body:{
    name:"CI Operations",description:"Top-level organization folder",memberIds:[workerOne.user.id],managerId:workerOne.user.id
  }});
  assert.equal(rootFolder.name,"CI Operations","admin can create an organization folder");
  assert.deepEqual(rootFolder.members.map(member=>member.id),[workerOne.user.id],"folder membership is stored");
  const childFolder=await call("/organization/folders",{method:"POST",token:login.token,expected:201,body:{
    name:"CI IT",parentId:rootFolder.id,memberIds:[workerOne.user.id],managerId:workerOne.user.id
  }});
  assert.equal(childFolder.parent_id,rootFolder.id,"organization folders support nesting");
  await call("/organization/folders/"+rootFolder.id,{method:"PATCH",token:login.token,expected:400,body:{parentId:childFolder.id}});
  await call("/organization/folders/"+childFolder.id,{method:"PATCH",token:login.token,expected:400,body:{parentId:childFolder.id}});
  const cycleFolderA=await call("/organization/folders",{method:"POST",token:login.token,expected:201,body:{name:"CI Cycle A"}});
  const cycleFolderB=await call("/organization/folders",{method:"POST",token:login.token,expected:201,body:{name:"CI Cycle B"}});
  const cycleAttempts=await Promise.all([
    fetch(base+"/organization/folders/"+cycleFolderA.id,{method:"PATCH",headers:{Authorization:"Bearer "+login.token,"Content-Type":"application/json"},body:JSON.stringify({parentId:cycleFolderB.id})}),
    fetch(base+"/organization/folders/"+cycleFolderB.id,{method:"PATCH",headers:{Authorization:"Bearer "+login.token,"Content-Type":"application/json"},body:JSON.stringify({parentId:cycleFolderA.id})})
  ]);
  assert.deepEqual(cycleAttempts.map(response=>response.status).sort((a,b)=>a-b),[200,400],"concurrent folder moves cannot create a hierarchy cycle");
  const cycleTree=await call("/organization/folders",{token:login.token});
  const cycleAState=cycleTree.items.find(folder=>folder.id===cycleFolderA.id);
  const cycleBState=cycleTree.items.find(folder=>folder.id===cycleFolderB.id);
  assert.ok(cycleAState.parentId===cycleFolderB.id||cycleBState.parentId===cycleFolderA.id,"exactly one concurrent move is applied");
  const cycleChild=cycleAState.parentId?cycleFolderA:cycleFolderB;
  const cycleParent=cycleAState.parentId?cycleFolderB:cycleFolderA;
  await call("/organization/folders/"+cycleChild.id,{method:"DELETE",token:login.token});
  await call("/organization/folders/"+cycleParent.id,{method:"DELETE",token:login.token});
  await call("/organization/folders",{method:"POST",token:login.token,expected:409,body:{
    name:"ci operations",memberIds:[workerOne.user.id]
  }});
  const folderTree=await call("/organization/folders",{token:login.token});
  assert.ok(folderTree.items.some(folder=>folder.id===rootFolder.id),"employees can view their organization folder tree");
  const folderMembershipDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await folderMembershipDb.query(
      "UPDATE memberships SET is_active=false WHERE organization_id=$1 AND user_id=$2",
      [initialized.organization.id,workerOne.user.id]
    );
    const inactiveFolderTree=await call("/organization/folders",{token:login.token});
    const inactiveRoot=inactiveFolderTree.items.find(folder=>folder.id===rootFolder.id);
    assert.equal(inactiveRoot.members.some(member=>member.id===workerOne.user.id),false,"inactive organization memberships are excluded from folder members");
    await call("/organization/folders/"+childFolder.id,{method:"PATCH",token:login.token,expected:400,body:{
      name:"CI IT Support",memberIds:[workerOne.user.id],managerId:workerOne.user.id
    }});
  }finally{
    await folderMembershipDb.query(
      "UPDATE memberships SET is_active=true WHERE organization_id=$1 AND user_id=$2",
      [initialized.organization.id,workerOne.user.id]
    );
    await folderMembershipDb.end();
  }
  await call("/organization/folders/"+rootFolder.id,{method:"DELETE",token:login.token,expected:409});
  const updatedFolder=await call("/organization/folders/"+childFolder.id,{method:"PATCH",token:login.token,body:{
    name:"CI IT Support",memberIds:[workerTwo.user.id],managerId:workerTwo.user.id
  }});
  assert.equal(updatedFolder.name,"CI IT Support","admin can rename folders and update members");
  await call("/organization/folders/"+childFolder.id,{method:"DELETE",token:login.token});
  await call("/organization/folders/"+rootFolder.id,{method:"DELETE",token:login.token});
  const activeFolders=await call("/organization/folders",{token:login.token});
  assert.equal(activeFolders.items.some(folder=>folder.id===rootFolder.id),false,"archived folders are hidden from the active tree");
  const archivedFolders=await call("/organization/folders?includeInactive=1",{token:login.token});
  assert.equal(archivedFolders.items.find(folder=>folder.id===rootFolder.id)?.isActive,false,"admin can inspect archived folders");
  await call("/organization/folders",{method:"POST",token:login.token,expected:400,body:{name:"CI Under Archived",parentId:rootFolder.id}});

  const serviceFolder=await call("/organization/folders",{method:"POST",token:login.token,expected:201,body:{
    name:"CI Service Desk",memberIds:[workerOne.user.id],managerId:workerOne.user.id
  }});
  const serviceTeam=await call("/team/teams",{method:"POST",token:login.token,expected:201,body:{
    name:"CI Default Service Team",memberIds:[workerOne.user.id,workerTwo.user.id]
  }});
  const serviceTeamOptions=await call("/services/teams",{token:login.token});
  assert.ok(serviceTeamOptions.items.some(team=>team.id===serviceTeam.id),"service managers can select active teams for service defaults");
  await call("/services/teams",{token:workerOne.token,expected:403});
  const serviceDirection=await call("/services/directions",{method:"POST",token:login.token,expected:201,body:{
    name:"IT Support",description:"Internal IT requests",color:"#2563eb",sortOrder:10
  }});
  assert.equal(serviceDirection.name,"IT Support","admin can create a configurable service direction");
  await call("/services/directions",{method:"POST",token:login.token,expected:409,body:{
    name:"it support",description:"Duplicate direction"
  }});
  const serviceType=await call("/services/request-types",{method:"POST",token:login.token,expected:201,body:{
    directionId:serviceDirection.id,name:"Printer issue",description:"Printer setup or repair",
    requiresObject:true,requiresLocation:true,defaultTeamId:serviceTeam.id,folderIds:[serviceFolder.id],sortOrder:5
  }});
  assert.equal(serviceType.requires_object,true,"request type can require an object");
  assert.equal(serviceType.requires_location,true,"request type can require a room or location");
  const serviceCatalog=await call("/services/catalog",{token:login.token});
  const listedDirection=serviceCatalog.items.find(item=>item.id===serviceDirection.id);
  assert.equal(listedDirection.request_types[0].name,"Printer issue","catalog returns request types under their direction");
  assert.equal(listedDirection.request_types[0].defaultTeamId,serviceTeam.id,"catalog returns the configured default team");
  assert.deepEqual(listedDirection.request_types[0].folders.map(folder=>folder.id),[serviceFolder.id],"request type can be linked to an organization department");
  await call("/services/request-types/"+serviceType.id,{method:"PATCH",token:login.token,body:{description:"Updated without changing department links"}});
  const catalogAfterDescriptionEdit=await call("/services/catalog",{token:login.token});
  const catalogTypeAfterDescriptionEdit=catalogAfterDescriptionEdit.items.find(item=>item.id===serviceDirection.id).request_types[0];
  assert.deepEqual(catalogTypeAfterDescriptionEdit.folders.map(folder=>folder.id),[serviceFolder.id],"editing a request type without folderIds preserves its department links");
  assert.equal(catalogTypeAfterDescriptionEdit.defaultTeamId,serviceTeam.id,"editing a request type description preserves its default team");
  const clearedDefaultTeam=await call("/services/request-types/"+serviceType.id,{method:"PATCH",token:login.token,body:{defaultTeamId:null}});
  assert.equal(clearedDefaultTeam.default_team_id,null,"service manager can clear the default team explicitly");
  await call("/services/request-types/"+serviceType.id,{method:"PATCH",token:login.token,body:{defaultTeamId:serviceTeam.id}});
  await call("/services/request-types/"+serviceType.id,{method:"PATCH",token:login.token,expected:400,body:{defaultTeamId:"00000000-0000-4000-8000-000000000000"}});
  const teamRequestType=await call("/services/request-types",{method:"POST",token:login.token,expected:201,body:{
    directionId:serviceDirection.id,name:"General team request",description:"Default team routing smoke test",
    defaultTeamId:serviceTeam.id,folderIds:[]
  }});
  const teamTicket=await call("/tickets",{method:"POST",token:login.token,expected:201,body:{
    title:"CI team assignment ticket",description:"Verify team default and individual participation",
    objectId:object.id,priority:"normal",requesterName:"CI Dispatcher",requesterPhone:"+37120000000",
    serviceRequestTypeId:teamRequestType.id
  }});
  assert.equal(teamTicket.default_team_id,serviceTeam.id,"new tickets inherit the service type default team suggestion");
  const editedTeamTicket=await call("/tickets/"+teamTicket.id,{method:"PATCH",token:login.token,body:{
    title:"CI team assignment ticket updated",description:"Default team remains attached after editing",
    objectId:object.id,priority:"normal"
  }});
  assert.equal(editedTeamTicket.default_team_id,serviceTeam.id,"editing ticket details preserves its service default team");

  const teamAssignment=await call("/tickets/"+teamTicket.id+"/team-assignment",{method:"POST",token:login.token,expected:201,body:{
    teamId:serviceTeam.id,leadUserId:workerOne.user.id
  }});
  assert.equal(teamAssignment.items.length,2,"team assignment snapshots all currently eligible team members");
  assert.ok(teamAssignment.items.every(item=>item.assignment_status==="pending"),"each team member must confirm participation independently");
  assert.equal(teamAssignment.items.find(item=>item.user_id===workerOne.user.id).is_lead,true,"selected lead is identified separately from other participants");
  const workerOneParticipants=await call("/tickets/"+teamTicket.id+"/participants",{token:workerOne.token});
  assert.equal(workerOneParticipants.items.length,2,"invited employee can view the ticket participant list");
  await call("/tickets/"+teamTicket.id+"/participants/"+teamAssignment.items.find(item=>item.user_id===workerOne.user.id).id+"/respond",{method:"POST",token:workerTwo.token,expected:404,body:{decision:"accept"}});
  await call("/tickets/"+teamTicket.id+"/employee-status",{method:"PATCH",token:workerTwo.token,expected:403,body:{status:"in_progress"}});
  await call("/tickets/"+teamTicket.id+"/reports",{method:"POST",token:workerTwo.token,expected:403,body:{
    findings:"Pending participant must not report",workDone:"This report must be rejected",resolutionType:"not_resolved"
  }});
  const workerTwoTickets=await call("/tickets",{token:workerTwo.token});
  assert.ok(workerTwoTickets.items.some(item=>item.id===teamTicket.id),"pending team participants can see their assigned ticket");
  await call("/tickets/"+teamTicket.id+"/participants/"+teamAssignment.items.find(item=>item.user_id===workerOne.user.id).id+"/respond",{method:"POST",token:workerOne.token,body:{decision:"accept"}});
  await call("/tickets/"+teamTicket.id+"/participants/"+teamAssignment.items.find(item=>item.user_id===workerTwo.user.id).id+"/respond",{method:"POST",token:workerTwo.token,body:{decision:"accept"}});
  const ticketAfterTeamAccept=await call("/tickets",{token:login.token});
  assert.equal(ticketAfterTeamAccept.items.find(item=>item.id===teamTicket.id).assignee_id,workerOne.user.id,"lead acceptance assigns the ticket's primary executor");
  const workerTwoWorkload=await call("/team/workload",{token:workerTwo.token});
  assert.equal(workerTwoWorkload.items.find(item=>item.id===workerTwo.user.id).active,1,"accepted additional participant is included in individual active workload");
  const teamMemberSchedule=await call("/tickets/"+teamTicket.id+"/schedule",{method:"PATCH",token:workerTwo.token,body:{
    plannedAt:new Date(Date.now()+2*86400000).toISOString(),deadlineAt:new Date(Date.now()+30*86400000).toISOString()
  }});
  assert.equal(teamMemberSchedule.deadline_at,null,"an accepted team member may schedule a visit but cannot change the deadline");
  await call("/tickets/"+teamTicket.id+"/reports",{method:"POST",token:workerTwo.token,expected:201,body:{
    findings:"Team member inspection",workDone:"Checked the equipment and documented findings",resolutionType:"not_resolved"
  }});
  const teamMemberReports=await call("/tickets/"+teamTicket.id+"/reports",{token:workerTwo.token});
  assert.ok(teamMemberReports.items.some(report=>report.author_name==="CI Worker Two"),"accepted team member can add an individual work report");
  await call("/tickets/"+teamTicket.id+"/employee-status",{method:"PATCH",token:workerTwo.token,expected:403,body:{status:"completed"}});
  await call("/tickets/"+teamTicket.id+"/employee-status",{method:"PATCH",token:workerTwo.token,body:{status:"in_progress"}});
  await call("/tickets/"+teamTicket.id+"/participants/"+teamAssignment.items.find(item=>item.user_id===workerTwo.user.id).id+"/respond",{method:"POST",token:workerTwo.token,expected:409,body:{decision:"accept"}});
  await call("/tickets/"+teamTicket.id+"/team-assignment",{method:"POST",token:workerOne.token,expected:403,body:{
    teamId:serviceTeam.id,leadUserId:workerOne.user.id
  }});
  const temporaryTeamTicket=await call("/tickets",{method:"POST",token:login.token,expected:201,body:{
    title:"CI temporary team ticket",description:"Verify temporary team assignment",
    objectId:object.id,priority:"normal",requesterName:"CI Dispatcher",requesterPhone:"+37120000000",
    serviceRequestTypeId:teamRequestType.id
  }});
  const temporaryTeamAssignment=await call("/tickets/"+temporaryTeamTicket.id+"/team-assignment",{method:"POST",token:login.token,expected:201,body:{
    teamName:"CI Temporary Crew",memberIds:[workerOne.user.id,workerTwo.user.id],leadUserId:workerOne.user.id
  }});
  assert.equal(temporaryTeamAssignment.items.length,2,"temporary team assignment includes selected active employees");
  assert.ok(temporaryTeamAssignment.items.every(item=>item.team_id===null&&item.team_name_snapshot==="CI Temporary Crew"),"temporary team name is snapshotted without creating a permanent team");
  await call("/tickets/"+temporaryTeamTicket.id+"/participants/"+temporaryTeamAssignment.items.find(item=>item.user_id===workerTwo.user.id).id+"/respond",{method:"POST",token:workerTwo.token,body:{decision:"accept"}});
  const beforeDesignatedLeadAccepts=await call("/tickets",{token:login.token});
  assert.equal(beforeDesignatedLeadAccepts.items.find(item=>item.id===temporaryTeamTicket.id).assignee_id,null,"an early acceptance by another member does not replace the still-pending designated lead");
  await call("/tickets/"+temporaryTeamTicket.id+"/participants/"+temporaryTeamAssignment.items.find(item=>item.user_id===workerOne.user.id).id+"/respond",{method:"POST",token:workerOne.token,body:{decision:"accept"}});
  const afterDesignatedLeadAccepts=await call("/tickets",{token:login.token});
  assert.equal(afterDesignatedLeadAccepts.items.find(item=>item.id===temporaryTeamTicket.id).assignee_id,workerOne.user.id,"the designated lead can accept after another participant has already accepted");
  await call("/tickets/"+temporaryTeamTicket.id+"/team-assignment",{method:"POST",token:login.token,expected:400,body:{
    teamName:"CI Invalid Crew",memberIds:[workerOne.user.id,workerOne.user.id],leadUserId:workerOne.user.id
  }});
  await call("/team/availability",{method:"POST",token:login.token,body:{
    targetUserId:workerOne.user.id,status:"unavailable",reason:"CI availability exclusion test"
  }});
  const ticketWithUnavailableMember=await call("/tickets",{method:"POST",token:login.token,expected:201,body:{
    title:"CI partial team availability ticket",description:"One team member is unavailable",
    objectId:object.id,priority:"normal",requesterName:"CI Dispatcher",requesterPhone:"+37120000000",
    serviceRequestTypeId:teamRequestType.id
  }});
  const partialTeamAssignment=await call("/tickets/"+ticketWithUnavailableMember.id+"/team-assignment",{method:"POST",token:login.token,expected:201,body:{
    teamId:serviceTeam.id,leadUserId:workerOne.user.id
  }});
  assert.equal(partialTeamAssignment.items.length,1,"an unavailable employee is excluded without blocking the rest of the team");
  assert.equal(partialTeamAssignment.items[0].user_id,workerTwo.user.id,"the available colleague remains assigned");
  assert.equal(partialTeamAssignment.leadReassigned,true,"the available colleague becomes lead when the requested lead is unavailable");
  assert.equal(partialTeamAssignment.leadUserId,workerTwo.user.id,"fallback lead is explicitly returned to the dispatcher");
  assert.equal(partialTeamAssignment.items[0].is_lead,true,"the available colleague is marked as the lead in the assignment snapshot");
  await call("/tickets/"+ticketWithUnavailableMember.id+"/participants/"+partialTeamAssignment.items[0].id+"/respond",{method:"POST",token:workerTwo.token,body:{decision:"accept"}});
  const ticketWithNewLead=await call("/tickets",{token:login.token});
  assert.equal(ticketWithNewLead.items.find(item=>item.id===ticketWithUnavailableMember.id).assignee_id,workerTwo.user.id,"remaining team member can accept and lead the work");
  await call("/team/availability",{method:"POST",token:login.token,body:{targetUserId:workerOne.user.id,status:"available"}});
  const ticketAfterLeadDecline=await call("/tickets",{method:"POST",token:login.token,expected:201,body:{
    title:"CI team lead decline ticket",description:"Another member should continue after the lead declines",
    objectId:object.id,priority:"normal",requesterName:"CI Dispatcher",requesterPhone:"+37120000000",
    serviceRequestTypeId:teamRequestType.id
  }});
  const assignmentAfterLeadDecline=await call("/tickets/"+ticketAfterLeadDecline.id+"/team-assignment",{method:"POST",token:login.token,expected:201,body:{
    teamId:serviceTeam.id,leadUserId:workerOne.user.id
  }});
  await call("/tickets/"+ticketAfterLeadDecline.id+"/participants/"+assignmentAfterLeadDecline.items.find(item=>item.user_id===workerOne.user.id).id+"/respond",{method:"POST",token:workerOne.token,body:{decision:"decline"}});
  await call("/tickets/"+ticketAfterLeadDecline.id+"/participants/"+assignmentAfterLeadDecline.items.find(item=>item.user_id===workerTwo.user.id).id+"/respond",{method:"POST",token:workerTwo.token,body:{decision:"accept"}});
  const ticketAfterReplacementLead=await call("/tickets",{token:login.token});
  assert.equal(ticketAfterReplacementLead.items.find(item=>item.id===ticketAfterLeadDecline.id).assignee_id,workerTwo.user.id,"another participant can take over when the selected lead declines");
  const participantsAfterReplacement=await call("/tickets/"+ticketAfterLeadDecline.id+"/participants",{token:login.token});
  assert.equal(participantsAfterReplacement.items.find(item=>item.user_id===workerTwo.user.id).is_lead,true,"the accepting colleague is promoted to lead after the original lead declines");

  await call("/settings/qr",{method:"PATCH",token:login.token,body:{enabled:true}});
  const recreatedPublicLink=await call("/objects/"+object.id+"/public-link",{method:"POST",token:login.token,expected:201});
  const qrPublicToken=recreatedPublicLink.token;
  const qrContract=await call("/contracts",{method:"POST",token:login.token,expected:201,body:{
    customerId:publicCustomer.id,contractNumber:"CI-PUBLIC-QR-002",startDate:new Date().toISOString().slice(0,10),endDate:"2099-12-31",objectIds:[object.id]
  }});
  const qrCatalog=await call("/public/requests/"+qrPublicToken);
  assert.ok(qrCatalog.serviceTypes.some(item=>item.id===serviceType.id),"public QR form exposes active service types without internal department details");
  const qrDepartmentTicket=await call("/public/requests/"+qrPublicToken,{method:"POST",expected:201,body:{
    requesterName:"CI QR Service Applicant",requesterPhone:"+37120000001",description:"Не работает принтер в кабинете.",
    reportedPriority:"normal",occurredOn:new Date().toISOString().slice(0,10),serviceRequestTypeId:serviceType.id,locationText:"Room 14"
  }});
  const qrDepartmentDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    const savedQrTicket=await qrDepartmentDb.query("SELECT id,source,service_request_type_id,department_folder_id,location_text FROM tickets WHERE organization_id=$1 AND number=$2",[initialized.organization.id,qrDepartmentTicket.number]);
    assert.equal(savedQrTicket.rows[0].source,"public","QR ticket retains its public source");
    assert.equal(savedQrTicket.rows[0].service_request_type_id,serviceType.id,"QR ticket stores the selected service type");
    assert.equal(savedQrTicket.rows[0].department_folder_id,serviceFolder.id,"QR ticket is routed to its configured department");
    assert.equal(savedQrTicket.rows[0].location_text,"Room 14","QR ticket stores the room or work location");
    const qrDepartmentMemberNotifications=await call("/notifications",{token:workerOne.token});
    assert.ok(qrDepartmentMemberNotifications.items.some(item=>item.entity_id===savedQrTicket.rows[0].id&&item.title==="Новая заявка в подразделении"),"QR-routed ticket notifies its department");
    const qrOtherEmployeeNotifications=await call("/notifications",{token:workerTwo.token});
    assert.equal(qrOtherEmployeeNotifications.items.some(item=>item.entity_id===savedQrTicket.rows[0].id),false,"QR-routed department notification stays private to authorized recipients");
  }finally{await qrDepartmentDb.end();}
  await call("/public/requests/"+qrPublicToken,{method:"POST",expected:400,body:{
    requesterName:"CI QR Missing Room",requesterPhone:"+37120000002",description:"Не работает принтер.",
    reportedPriority:"normal",serviceRequestTypeId:serviceType.id
  }});
  await call("/contracts/"+qrContract.id+"/terminate",{method:"POST",token:login.token,body:{terminatedAt:new Date().toISOString().slice(0,10),reason:"CI QR routing test cleanup"}});

  const departmentTicket=await call("/tickets",{method:"POST",token:login.token,expected:201,body:{
    title:"CI department queue ticket",description:"A ticket should be visible only to the configured department",objectId:object.id,
    priority:"normal",serviceRequestTypeId:serviceType.id,departmentFolderId:serviceFolder.id,locationText:"Room 12"
  }});
  assert.equal(departmentTicket.service_request_type_id,serviceType.id,"ticket stores its service request type");
  assert.equal(departmentTicket.department_folder_id,serviceFolder.id,"ticket stores its target department");
  assert.equal(departmentTicket.location_text,"Room 12","ticket stores the specific room or work location");
  await call("/tickets",{method:"POST",token:login.token,expected:400,body:{title:"CI missing object",serviceRequestTypeId:serviceType.id,departmentFolderId:serviceFolder.id,locationText:"Room 12"}});
  await call("/tickets",{method:"POST",token:login.token,expected:400,body:{title:"CI missing room",objectId:object.id,serviceRequestTypeId:serviceType.id,departmentFolderId:serviceFolder.id}});
  const departmentMemberTickets=await call("/tickets",{token:workerOne.token});
  assert.ok(departmentMemberTickets.items.some(item=>item.id===departmentTicket.id),"department member can see the new department queue ticket");
  const otherEmployeeTickets=await call("/tickets",{token:workerTwo.token});
  assert.equal(otherEmployeeTickets.items.some(item=>item.id===departmentTicket.id),false,"employees outside the department cannot see its unassigned queue");
  const departmentMemberNotifications=await call("/notifications",{token:workerOne.token});
  assert.ok(departmentMemberNotifications.items.some(item=>item.entity_id===departmentTicket.id&&item.title==="Новая заявка в подразделении"),"department members receive a notification for their queue");
  const otherEmployeeNotifications=await call("/notifications",{token:workerTwo.token});
  assert.equal(otherEmployeeNotifications.items.some(item=>item.entity_id===departmentTicket.id),false,"employees outside the department do not receive private department queue notifications");
  await call("/tickets/"+departmentTicket.id+"/claim",{method:"POST",token:workerTwo.token,expected:404});
  const departmentClaim=await call("/tickets/"+departmentTicket.id+"/claim",{method:"POST",token:workerOne.token,expected:200});
  assert.equal(departmentClaim.assignee_id,workerOne.user.id,"department member can claim a ticket from their department queue");
  const departmentTransferTargets=await call("/team/transfer-targets?ticketId="+departmentTicket.id,{token:workerOne.token});
  assert.equal(departmentTransferTargets.items.some(item=>item.id===workerTwo.user.id),false,"employees can transfer a department ticket only to colleagues in that department");
  await call("/tickets/"+departmentTicket.id+"/transfer-offers",{method:"POST",token:workerOne.token,expected:400,body:{targetUserId:workerTwo.user.id,message:"Outside department test"}});
  await call("/tickets/"+departmentTicket.id+"/assignee",{method:"PATCH",token:availabilityManagerAccepted.token,expected:400,body:{assigneeId:workerTwo.user.id}});
  const editedDepartmentTicket=await call("/tickets/"+departmentTicket.id,{method:"PATCH",token:login.token,body:{
    title:"CI department queue ticket updated",description:"The department route remains attached after editing",
    objectId:object.id,priority:"normal",serviceRequestTypeId:serviceType.id,departmentFolderId:serviceFolder.id,locationText:"Room 13"
  }});
  assert.equal(editedDepartmentTicket.department_folder_id,serviceFolder.id,"editing a ticket preserves its department route");
  assert.equal(editedDepartmentTicket.location_text,"Room 13","editing a ticket updates its room or work location");


  await call("/services/directions",{method:"POST",token:workerOne.token,expected:403,body:{
    name:"Unauthorized direction"
  }});
  const updatedServiceType=await call("/services/request-types/"+serviceType.id,{method:"PATCH",token:login.token,body:{
    name:"Printer and scanner issue",requiresLocation:false,folderIds:[]
  }});
  assert.equal(updatedServiceType.name,"Printer and scanner issue","admin can edit request type configuration");
  assert.equal(updatedServiceType.requires_location,false,"admin can change required location fields");
  const catalogAfterFolderRemoval=await call("/services/catalog",{token:login.token});
  const updatedListedType=catalogAfterFolderRemoval.items.find(item=>item.id===serviceDirection.id).request_types[0];
  assert.deepEqual(updatedListedType.folders,[],"department links can be cleared from a request type");
  await call("/services/directions/"+serviceDirection.id,{method:"PATCH",token:login.token,body:{isActive:false}});
  const activeServiceCatalog=await call("/services/catalog",{token:login.token});
  assert.equal(activeServiceCatalog.items.some(item=>item.id===serviceDirection.id),false,"archived service directions are hidden from regular catalog");
  const fullServiceCatalog=await call("/services/catalog?includeInactive=1",{token:login.token});
  assert.ok(fullServiceCatalog.items.some(item=>item.id===serviceDirection.id),"service managers can inspect archived directions");

  const futureAbsenceStart=new Date(Date.now()+10*86400000).toISOString().slice(0,10);
  const futureAbsenceEnd=new Date(Date.now()+12*86400000).toISOString().slice(0,10);
  const conflictingVisitAt=new Date(futureAbsenceStart+"T10:00:00.000Z").toISOString();
  const conflictTicket=await call("/tickets",{method:"POST",token:login.token,expected:201,body:{
    title:"CI ticket already planned during leave",description:"Existing planned work must be surfaced when an absence is registered",objectId:object.id,priority:"normal"
  }});
  await call(`/tickets/${conflictTicket.id}/schedule`,{method:"PATCH",token:login.token,body:{plannedAt:conflictingVisitAt,deadlineAt:null}});
  await call(`/tickets/${conflictTicket.id}/assignee`,{method:"PATCH",token:login.token,body:{assigneeId:workerTwo.user.id}});
  await call(`/tickets/${teamTicket.id}/schedule`,{method:"PATCH",token:login.token,body:{plannedAt:conflictingVisitAt,deadlineAt:null}});
  const createdFutureAbsence=await call("/team/absences",{method:"POST",token:availabilityManagerAccepted.token,expected:201,body:{
    targetUserId:workerTwo.user.id,type:"vacation",startsOn:futureAbsenceStart,endsOn:futureAbsenceEnd,note:"Future scheduled absence"
  }});
  assert.equal(createdFutureAbsence.scheduleConflicts,2,"registering an absence warns about both directly assigned and accepted team-participant visits");
  const managerAbsenceNotifications=await call("/notifications",{token:availabilityManagerAccepted.token});
  assert.ok(managerAbsenceNotifications.items.some(item=>item.entity_type==="staff_absence"&&item.title==="Плановые выезды пересекаются с отсутствием"),"manager is notified about scheduled visits overlapping a new absence");
  const upcomingAbsenceWorkload=await call("/team/workload",{token:login.token});
  const workerTwoUpcomingAbsence=upcomingAbsenceWorkload.items.find(person=>person.id===workerTwo.user.id);
  assert.equal(workerTwoUpcomingAbsence.next_absence_type,"vacation","team workload includes the next approved future absence");
  assert.equal(String(workerTwoUpcomingAbsence.next_absence_starts_on).slice(0,10),futureAbsenceStart,"future absence start date is exposed to authorized team workload");
  const futureVisitTicket=await call("/tickets",{method:"POST",token:login.token,expected:201,body:{
    title:"CI future visit availability guard",description:"A future visit must respect the assigned employee's approved absence",objectId:object.id,priority:"normal"
  }});
  const visitDuringAbsence=new Date(Date.now()+11*86400000+10*60*60*1000).toISOString();
  const visitAfterAbsence=new Date(Date.now()+14*86400000+10*60*60*1000).toISOString();
  const visitDeadline=new Date(Date.now()+15*86400000+10*60*60*1000).toISOString();
  await call(`/tickets/${futureVisitTicket.id}/schedule`,{method:"PATCH",token:login.token,body:{plannedAt:visitDuringAbsence,deadlineAt:visitDeadline}});
  await call(`/tickets/${futureVisitTicket.id}/assignee`,{method:"PATCH",token:login.token,expected:409,body:{assigneeId:workerTwo.user.id}});
  await call(`/tickets/${futureVisitTicket.id}/schedule`,{method:"PATCH",token:login.token,body:{plannedAt:visitAfterAbsence,deadlineAt:visitDeadline}});
  await call(`/tickets/${futureVisitTicket.id}/assignee`,{method:"PATCH",token:login.token,body:{assigneeId:workerTwo.user.id}});
  await call(`/tickets/${futureVisitTicket.id}/schedule`,{method:"PATCH",token:workerTwo.token,expected:409,body:{plannedAt:visitDuringAbsence,deadlineAt:visitDeadline}});
  await call(`/tickets/${futureVisitTicket.id}/schedule`,{method:"PATCH",token:workerTwo.token,body:{plannedAt:visitAfterAbsence,deadlineAt:visitDeadline}});

  await call("/users/"+workerOne.user.id+"/active",{method:"PATCH",token:login.token,body:{isActive:false}});
  await call("/auth/me",{token:workerOne.token,expected:401});
  await call("/users/"+workerOne.user.id+"/active",{method:"PATCH",token:login.token,body:{isActive:true}});
  await call("/auth/me",{token:workerOne.token,expected:401});
  const workerOneReauthenticated=await call("/auth/login",{method:"POST",body:{organizationSlug:slug,login:"ci-worker-one",password:"x"}});
  workerOne.token=workerOneReauthenticated.token;
  await call("/auth/me",{token:workerOne.token});

  await call("/team/availability",{method:"POST",token:workerOne.token,body:{
    status:"busy",reason:"Работа на другом объекте",availableUntil:new Date(Date.now()+60*60*1000).toISOString()
  }});
  const employeeOwnAvailability=await call("/team/workload",{token:workerOne.token});
  assert.equal(employeeOwnAvailability.items.find(person=>person.id===workerOne.user.id).availability_status,"busy","employee can set their own external availability");
  assert.deepEqual(employeeOwnAvailability.items.map(person=>person.id),[workerOne.user.id],"employee workload response is restricted to their own data");
  const managerWorkload=await call("/team/workload",{token:availabilityManagerAccepted.token});
  assert.ok(managerWorkload.items.some(person=>person.id===workerOne.user.id),"manager with users.view can inspect team workload");
  await call("/team/availability",{method:"POST",token:workerOne.token,expected:403,body:{
    targetUserId:initialized.user.id,status:"busy",reason:"Unauthorized change"
  }});
  await call("/team/availability",{method:"POST",token:workerOne.token,body:{
    status:"busy",reason:"Время занятости уже истекло",availableUntil:new Date(Date.now()-60*1000).toISOString()
  }});
  const expiredAvailability=await call("/team/workload",{token:login.token});
  assert.equal(expiredAvailability.items.find(person=>person.id===workerOne.user.id).availability_status,"available","expired availability is immediately treated as available");
  const transferTicket=await call("/tickets",{method:"POST",token:login.token,expected:201,body:{
    title:"CI team transfer ticket",description:"Verify employee handoff",objectId:object.id,priority:"normal"
  }});
  await call(`/tickets/${transferTicket.id}/assignee`,{method:"PATCH",token:login.token,body:{assigneeId:workerOne.user.id}});
  const eligibleTransferTargets=await call(`/team/transfer-targets?ticketId=${transferTicket.id}`,{token:workerOne.token});
  assert.ok(eligibleTransferTargets.items.some(person=>person.id===workerTwo.user.id),"employee can list colleagues eligible for this ticket transfer");
  const noTransferTargetHash=await bcrypt.hash("No-Transfer-Password-2026!",12);
  const noTransferTargetDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  let noTransferTargetId;
  try{
    const noTransferTarget=await noTransferTargetDb.query(
      "INSERT INTO users(email,full_name,password_hash) VALUES($1,$2,$3) RETURNING id",
      ["no-transfer-target@example.invalid","No Transfer Target",noTransferTargetHash]
    );
    noTransferTargetId=noTransferTarget.rows[0].id;
    await noTransferTargetDb.query(
      "INSERT INTO memberships(organization_id,user_id,role,permissions) VALUES($1,$2,'employee',$3::jsonb)",
      [initialized.organization.id,noTransferTargetId,JSON.stringify({"tickets.view":true})]
    );
  }finally{await noTransferTargetDb.end();}
  assert.equal(eligibleTransferTargets.items.some(person=>person.id===noTransferTargetId),false,"colleagues without transfer permission are excluded from target list");
  await call(`/tickets/${transferTicket.id}/transfer-offers`,{method:"POST",token:workerOne.token,expected:400,body:{targetUserId:noTransferTargetId,message:"Attempt to transfer to an unauthorized recipient"}});
  const workloadPrivateObject=await call("/objects",{method:"POST",token:login.token,expected:201,body:{name:"CI restricted workload object",address:"Test street 2"}});
  const workloadPrivateTicket=await call("/tickets",{method:"POST",token:login.token,expected:201,body:{title:"CI restricted workload ticket",description:"Must not be counted for a manager without object access",objectId:workloadPrivateObject.id,priority:"normal"}});
  await call(`/tickets/${workloadPrivateTicket.id}/assignee`,{method:"PATCH",token:login.token,body:{assigneeId:workerOne.user.id}});
  const accessDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await accessDb.query(
      "INSERT INTO user_object_access_settings(organization_id,user_id,restricted,override_enabled) VALUES($1,$2,true,true) ON CONFLICT(organization_id,user_id) DO UPDATE SET restricted=true,override_enabled=true",
      [initialized.organization.id,availabilityManager.id]
    );
    await accessDb.query(
      "INSERT INTO user_object_access(organization_id,user_id,object_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
      [initialized.organization.id,availabilityManager.id,object.id]
    );
  }finally{await accessDb.end();}
  const workload=await call("/team/workload",{token:login.token});
  const adminWorkerOneWorkload=workload.items.find(person=>person.id===workerOne.user.id);
  assert.ok(adminWorkerOneWorkload&&adminWorkerOneWorkload.active>=2,"admin workload includes assigned tickets across all organization objects");
  const managerRestrictedWorkload=await call("/team/workload",{token:availabilityManagerAccepted.token});
  const managerWorkerOneWorkload=managerRestrictedWorkload.items.find(person=>person.id===workerOne.user.id);
  assert.ok(managerWorkerOneWorkload&&managerWorkerOneWorkload.active>0&&managerWorkerOneWorkload.active<adminWorkerOneWorkload.active,"manager workload includes only tickets on objects they can access");
  const transferDuringAbsence=new Date(Date.now()+11*86400000+10*60*60*1000).toISOString();
  const transferAfterAbsence=new Date(Date.now()+14*86400000+10*60*60*1000).toISOString();
  await call(`/tickets/${transferTicket.id}/schedule`,{method:"PATCH",token:login.token,body:{plannedAt:transferDuringAbsence,deadlineAt:null}});
  const offer=await call(`/tickets/${transferTicket.id}/transfer-offers`,{method:"POST",token:workerOne.token,expected:201,body:{targetUserId:workerTwo.user.id,message:"You are closer to the site"}});
  assert.equal(offer.status,"pending");
  const inbox=await call("/ticket-transfer-offers",{token:workerTwo.token});
  assert.ok(inbox.items.some(item=>item.id===offer.id&&item.status==="pending"),"target employee receives the handoff offer");
  await call(`/tickets/${transferTicket.id}/transfer-offers/${offer.id}/respond`,{method:"POST",token:workerTwo.token,expected:409,body:{decision:"accept"}});
  await call(`/tickets/${transferTicket.id}/schedule`,{method:"PATCH",token:login.token,body:{plannedAt:transferAfterAbsence,deadlineAt:null}});
  await call(`/tickets/${transferTicket.id}/transfer-offers/${offer.id}/respond`,{method:"POST",token:workerTwo.token,body:{decision:"accept"}});
  const handoffWorkerTwoTickets=await call("/tickets",{token:workerTwo.token});
  assert.ok(handoffWorkerTwoTickets.items.some(item=>item.id===transferTicket.id&&item.assignee_id===workerTwo.user.id),"accepted handoff changes the ticket assignee");
  const transferHistory=await call(`/tickets/${transferTicket.id}/history`,{token:workerTwo.token});
  assert.ok(transferHistory.items.some(event=>event.action==="ticket.transferred"&&event.actor_name==="CI Worker Two"),"ticket history records the accepting employee");
  const staleOfferTicket=await call("/tickets",{method:"POST",token:login.token,expected:201,body:{title:"CI stale transfer offer",description:"Object access revocation must cancel pending offers",objectId:object.id,priority:"normal"}});
  await call(`/tickets/${staleOfferTicket.id}/assignee`,{method:"PATCH",token:login.token,body:{assigneeId:workerOne.user.id}});
  const staleOffer=await call(`/tickets/${staleOfferTicket.id}/transfer-offers`,{method:"POST",token:workerOne.token,expected:201,body:{targetUserId:workerTwo.user.id,message:"This offer should be cancelled after access revocation"}});
  const revokeOfferAccessDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await revokeOfferAccessDb.query(
      "INSERT INTO user_object_access_settings(organization_id,user_id,restricted,override_enabled) VALUES($1,$2,true,true) ON CONFLICT(organization_id,user_id) DO UPDATE SET restricted=true,override_enabled=true",
      [initialized.organization.id,workerTwo.user.id]
    );
  }finally{await revokeOfferAccessDb.end();}
  const scopedTransferTargets=await call(`/team/transfer-targets?ticketId=${staleOfferTicket.id}`,{token:workerOne.token});
  assert.equal(scopedTransferTargets.items.some(person=>person.id===workerTwo.user.id),false,"colleagues without access to the ticket object are not transfer targets");
  const inboxAfterAccessRevocation=await call("/ticket-transfer-offers",{token:workerTwo.token});
  assert.equal(inboxAfterAccessRevocation.items.some(item=>item.id===staleOffer.id),false,"transfer offers are hidden when object access is revoked");
  const staleOfferStatusDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    const staleOfferStatus=await staleOfferStatusDb.query("SELECT status FROM ticket_transfer_offers WHERE id=$1",[staleOffer.id]);
    assert.equal(staleOfferStatus.rows[0].status,"cancelled","revoked object access cancels the pending transfer offer");
  }finally{await staleOfferStatusDb.end();}

  const cancelledTicket=await call("/tickets",{method:"POST",token:login.token,expected:201,body:{
    title:"CI cancelled ticket",description:"Verify non-completion reason",objectId:object.id,priority:"normal"
  }});
  await call(`/tickets/${cancelledTicket.id}/status`,{method:"PATCH",token:login.token,expected:400,body:{status:"cancelled"}});
  const cancellationReason="Заказчик отказался от выполнения работ";
  await call(`/tickets/${cancelledTicket.id}/status`,{method:"PATCH",token:login.token,body:{status:"cancelled",nonCompletionReason:cancellationReason}});
  await call("/settings/modules",{method:"PATCH",token:login.token,body:{modules:{reports:true}}});
  const reportDate=new Date().toISOString().slice(0,10);
  const completedDuringPeriodTicket=await call("/tickets",{method:"POST",token:login.token,expected:201,body:{
    title:"CI completion date report",description:"Verify completion date differs from creation date",objectId:object.id,priority:"normal"
  }});
  const completionDateDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await completionDateDb.query("UPDATE tickets SET created_at=$1::date - interval '1 day' WHERE id=$2",[reportDate,completedDuringPeriodTicket.id]);
  }finally{await completionDateDb.end();}
  await call(`/tickets/${completedDuringPeriodTicket.id}/status`,{method:"PATCH",token:login.token,body:{status:"completed"}});
  await call(`/tickets/${completedDuringPeriodTicket.id}/status`,{method:"PATCH",token:login.token,body:{status:"in_progress"}});
  const periodReport=await call(`/reports/summary?from=${reportDate}&to=${reportDate}`,{token:login.token});
  assert.ok(periodReport.completed_in_period>=1,"period report counts a ticket completed in the selected period even when it was created earlier and later reopened");
  assert.ok(periodReport.non_completion_reasons.some(item=>item.reason===cancellationReason),"period report includes the reason a ticket was not completed");
  const dashboardAnalytics=await call("/dashboard/analytics?days=30",{token:login.token});
  assert.equal(dashboardAnalytics.daily.length,30,"dashboard analytics returns one point for each day in the selected period");
  assert.ok(dashboardAnalytics.total>=1,"dashboard analytics returns the current visible ticket total");
  assert.ok(dashboardAnalytics.daily.some(item=>item.created>0),"dashboard analytics includes daily ticket creation counts");
  assert.ok(dashboardAnalytics.statuses.some(item=>item.status==="in_progress"),"dashboard analytics includes ticket status distribution");
  assert.ok(Array.isArray(dashboardAnalytics.top_objects),"dashboard analytics returns the most active objects");
  await call("/dashboard/analytics?days=14",{token:login.token,expected:400});
  const restrictedObject=await call("/objects",{method:"POST",token:login.token,expected:201,body:{
    name:"CI restricted object",address:"Restricted street 2",notes:"Object scope smoke test"
  }});
  const restrictedTicket=await call("/tickets",{method:"POST",token:login.token,expected:201,body:{
    title:"CI restricted object ticket",description:"Must be hidden from scoped employee",objectId:restrictedObject.id,priority:"normal"
  }});
  const plannedAt=new Date(Date.now()+60*60*1000).toISOString();
  const deadlineAt=new Date(Date.now()+3*60*60*1000).toISOString();
  const scheduled=await call(`/tickets/${ticket.id}/schedule`,{method:"PATCH",token:login.token,body:{plannedAt,deadlineAt}});
  assert.ok(scheduled.planned_at);
  assert.ok(scheduled.deadline_at);
  await call(`/tickets/${ticket.id}/schedule`,{method:"PATCH",token:login.token,expected:400,body:{plannedAt:deadlineAt,deadlineAt:plannedAt}});

  const employeeScheduleTicket=await call("/tickets",{method:"POST",token:login.token,expected:201,body:{
    title:"CI employee planned visit",description:"Assigned employee can record an agreed visit without changing the deadline",objectId:object.id,priority:"normal"
  }});
  await call(`/tickets/${employeeScheduleTicket.id}/assignee`,{method:"PATCH",token:login.token,body:{assigneeId:workerOne.user.id}});
  const employeePlanAt=new Date(Date.now()+2*60*60*1000).toISOString();
  const employeeDeadlineAt=new Date(Date.now()+4*60*60*1000).toISOString();
  await call(`/tickets/${employeeScheduleTicket.id}/schedule`,{method:"PATCH",token:login.token,body:{plannedAt:employeePlanAt,deadlineAt:employeeDeadlineAt}});
  const employeeChangedPlanAt=new Date(Date.now()+3*60*60*1000).toISOString();
  const employeeScheduleResult=await call(`/tickets/${employeeScheduleTicket.id}/schedule`,{method:"PATCH",token:workerOne.token,body:{plannedAt:employeeChangedPlanAt,deadlineAt:null}});
  assert.equal(new Date(employeeScheduleResult.planned_at).toISOString(),employeeChangedPlanAt,"assigned employee can change the agreed visit date");
  assert.equal(new Date(employeeScheduleResult.deadline_at).toISOString(),employeeDeadlineAt,"assigned employee cannot change the completion deadline");
  await call(`/tickets/${employeeScheduleTicket.id}/schedule`,{method:"PATCH",token:workerTwo.token,expected:404,body:{plannedAt:employeePlanAt,deadlineAt:employeeDeadlineAt}});

  const reminderTicket=await call("/tickets",{method:"POST",token:login.token,expected:201,body:{
    title:"CI missed planned visit reminder",description:"The dispatcher should receive one reminder after the agreed visit time",objectId:object.id,priority:"normal"
  }});
  const reminderDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await reminderDb.query("UPDATE tickets SET planned_at=now()-interval '10 minutes' WHERE id=$1",[reminderTicket.id]);
    const reminderWorker=createTicketScheduleReminderWorker({database:reminderDb,logger:{info(){},error(){}}});
    const firstReminderCount=await reminderWorker.runOnce();
    assert.ok(firstReminderCount>=1,"missed planned visit creates a dispatcher notification");
    await reminderWorker.runOnce();
    const reminderRows=await reminderDb.query(
      "SELECT count(*)::int AS count FROM notifications WHERE entity_type='ticket' AND entity_id=$1 AND title='Плановый выезд пропущен'",
      [reminderTicket.id]
    );
    assert.ok(reminderRows.rows[0].count>=1,"the missed planned visit reminder is stored");
    const countAfterSecondSweep=reminderRows.rows[0].count;
    await reminderWorker.runOnce();
    const duplicateCheck=await reminderDb.query(
      "SELECT count(*)::int AS count FROM notifications WHERE entity_type='ticket' AND entity_id=$1 AND title='Плановый выезд пропущен'",
      [reminderTicket.id]
    );
    assert.equal(duplicateCheck.rows[0].count,countAfterSecondSweep,"repeated worker sweeps do not duplicate reminders");
  }finally{await reminderDb.end();}
  const tickets=await call("/tickets",{token:login.token});
  assert.ok(tickets.items.some(item=>item.id===ticket.id));
  const procurement=await call("/procurement",{method:"POST",token:login.token,expected:201,body:{
    itemName:"CI replacement power supply",quantity:1,unit:"шт.",objectId:object.id,ticketId:ticket.id,reason:"Smoke test equipment request"
  }});
  await call(`/procurement/${procurement.id}`,{method:"PATCH",token:login.token,expected:400,body:{status:"ready_for_pickup"}});
  await call(`/procurement/${procurement.id}`,{method:"PATCH",token:login.token,body:{status:"ready_for_pickup",pickupLocation:"CI office",responsibleName:"CI manager"}});
  await call(`/procurement/${procurement.id}`,{method:"PATCH",token:login.token,expected:400,body:{status:"received"}});
  const received=await call(`/procurement/${procurement.id}/confirm-received`,{method:"POST",token:login.token});
  assert.equal(received.status,"received");
  const procurementList=await call("/procurement",{token:login.token});
  assert.equal(procurementList.items.find(item=>item.id===procurement.id)?.status,"received");
  const notificationList=await call("/notifications",{token:login.token});
  assert.ok(notificationList.items.some(item=>item.title==="Получение оборудования подтверждено"));

  await call("/auth/me",{expected:401});

  await call(`/tickets/${ticket.id}/comments`,{method:"POST",token:login.token,expected:201,body:{body:"Private ticket comment for access test"}});
  const database=new pg.Pool({connectionString:process.env.DATABASE_URL});
  let assignedEmployeeId;
  let scopedManagerId;
  try{
    const assignedHash=await bcrypt.hash("Assigned-CI-Password-2026!",12);
    const assignedUser=await database.query(
      "INSERT INTO users(email,full_name,password_hash) VALUES($1,$2,$3) RETURNING id",
      ["assigned@example.invalid","Assigned Employee",assignedHash]
    );
    assignedEmployeeId=assignedUser.rows[0].id;
    const employeePermissions=JSON.stringify({"tickets.view":true,"tickets.view_all":false,"tickets.report_any":false,"tickets.comment":true,"tickets.edit":true,"tickets.create":true,"tickets.claim":true,"tickets.transfer":true,"procurement.view":true,"procurement.view_all":false,"procurement.create":true,"procurement.receive":true,"objects.view":true,"objects.create":true,"documents.view":true,"maintenance.view":true,"maintenance.complete":true});
    await database.query(
      "INSERT INTO memberships(organization_id,user_id,role,permissions) VALUES($1,$2,'employee',$3::jsonb)",
      [initialized.organization.id,assignedEmployeeId,employeePermissions]
    );
    const outsiderHash=await bcrypt.hash("Outsider-CI-Password-2026!",12);
    const outsider=await database.query(
      "INSERT INTO users(email,full_name,password_hash) VALUES($1,$2,$3) RETURNING id",
      ["outsider@example.invalid","Other Employee",outsiderHash]
    );
    await database.query(
      "INSERT INTO memberships(organization_id,user_id,role,permissions) VALUES($1,$2,'employee',$3::jsonb)",
      [initialized.organization.id,outsider.rows[0].id,employeePermissions]
    );
    await database.query("UPDATE memberships SET permissions=permissions||$1::jsonb WHERE organization_id=$2 AND user_id=$3",[JSON.stringify({"users.invite":true}),initialized.organization.id,outsider.rows[0].id]);
    const managerHash=await bcrypt.hash("Scoped-Manager-Password-2026!",12);
    const manager=await database.query("INSERT INTO users(email,full_name,password_hash) VALUES($1,$2,$3) RETURNING id",["scoped-manager@example.invalid","Scoped Manager",managerHash]);
    scopedManagerId=manager.rows[0].id;
    await database.query("INSERT INTO memberships(organization_id,user_id,role,permissions) VALUES($1,$2,$3,$4::jsonb)",[initialized.organization.id,scopedManagerId,"manager",JSON.stringify({"tickets.view":true,"tickets.view_all":false,"tickets.report_any":false,"tickets.comment":true,"users.view":true,"objects.view":true,"procurement.view":true,"procurement.view_all":false,"procurement.receive":true,"procurement.review":true})]);
    await database.query("UPDATE tickets SET status='accepted',assignee_id=$1 WHERE id=$2",[assignedEmployeeId,ticket.id]);
    await database.query("UPDATE tickets SET status='accepted',assignee_id=$1 WHERE id=$2",[assignedEmployeeId,restrictedTicket.id]);
    const organization=await database.query(
      "INSERT INTO organizations(name,slug) VALUES($1,$2) RETURNING id",
      ["Isolated CI Organization","isolated-ci"]
    );
    await database.query(
      "INSERT INTO organization_settings(organization_id,modules) VALUES($1,$2::jsonb)",
      [organization.rows[0].id,JSON.stringify({maintenance:true,procurement:true,documents:true,feedback:true,reports:false,calendar:true})]
    );
    const passwordHash=await bcrypt.hash("Isolated-CI-Password-2026!",12);
    const isolatedUser=await database.query(
      "INSERT INTO users(email,full_name,password_hash) VALUES($1,$2,$3) RETURNING id",
      ["isolated@example.invalid","Isolated Employee",passwordHash]
    );
    await database.query(
      "INSERT INTO memberships(organization_id,user_id,role,permissions) VALUES($1,$2,'employee',$3::jsonb)",
      [organization.rows[0].id,isolatedUser.rows[0].id,JSON.stringify({"tickets.view":true,"tickets.edit":true,"objects.view":true,"objects.comment":true,"documents.view":true,"documents.upload":true,"documents.delete":true,"users.view":true,"users.manage":true,"users.manage_permissions":true,"procurement.view":true,"procurement.review":true,"procurement.receive":true,"maintenance.view":true})]
    );
  }finally{await database.end();}

  await call(`/users/${assignedEmployeeId}/object-access`,{method:"PUT",token:login.token,body:{restricted:true,objectIds:[object.id]}});
  const assignedLogin=await call("/auth/login",{method:"POST",body:{
    organizationSlug:slug,login:"assigned@example.invalid",password:"Assigned-CI-Password-2026!"
  }});
  // Document permissions are independent: view does not imply upload or delete.
  const permissionDocumentForm=new FormData();
  permissionDocumentForm.append("file",new Blob(["document permission regression"],{type:"text/plain"}),"permission-check.txt");
  const permissionDocumentUpload=await fetch(base+`/objects/${object.id}/documents`,{
    method:"POST",headers:{Authorization:`Bearer ${login.token}`},body:permissionDocumentForm
  });
  assert.equal(permissionDocumentUpload.status,201,"admin creates document for permission tests");
  const permissionDocument=await permissionDocumentUpload.json();
  const readableDocumentList=await call(`/objects/${object.id}/documents`,{token:assignedLogin.token});
  assert.ok(readableDocumentList.items.some(item=>item.id===permissionDocument.id),"documents.view permits listing documents on accessible objects");
  const deniedDocumentUploadForm=new FormData();
  deniedDocumentUploadForm.append("file",new Blob(["must not upload"],{type:"text/plain"}),"denied-upload.txt");
  const deniedDocumentUpload=await fetch(base+`/objects/${object.id}/documents`,{
    method:"POST",headers:{Authorization:`Bearer ${assignedLogin.token}`},body:deniedDocumentUploadForm
  });
  assert.equal(deniedDocumentUpload.status,403,"documents.view does not imply documents.upload");
  await call(`/objects/${object.id}/documents/${permissionDocument.id}`,{method:"DELETE",token:assignedLogin.token,expected:403});
  const revokeDocumentViewDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await revokeDocumentViewDb.query("UPDATE memberships SET permissions=permissions-'documents.view' WHERE organization_id=$1 AND user_id=$2",[initialized.organization.id,assignedEmployeeId]);
  }finally{await revokeDocumentViewDb.end();}
  await call(`/objects/${object.id}/documents`,{token:assignedLogin.token,expected:403});
  const restoreDocumentViewDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await restoreDocumentViewDb.query("UPDATE memberships SET permissions=permissions||'{\"documents.view\":true}'::jsonb WHERE organization_id=$1 AND user_id=$2",[initialized.organization.id,assignedEmployeeId]);
  }finally{await restoreDocumentViewDb.end();}
  await call(`/objects/${object.id}/documents/${permissionDocument.id}`,{method:"DELETE",token:login.token});
  const assignedTicketsWithoutViewAll=await call("/tickets",{token:assignedLogin.token});
  const assignedReportWithoutViewAll=await call("/reports/summary?from="+reportDate+"&to="+reportDate,{token:assignedLogin.token});
  assert.equal(assignedTicketsWithoutViewAll.items.some(item=>item.id===transferTicket.id),false,"employee cannot list a colleague's ticket without tickets.view_all");
  const assignedObjectWithoutViewAll=await call("/objects/"+object.id,{token:assignedLogin.token});
  assert.equal(assignedObjectWithoutViewAll.tickets.some(item=>item.id===transferTicket.id),false,"object details respect tickets.view_all");
  const assignedHistoryWithoutViewAll=await call("/tickets/"+transferTicket.id+"/history",{token:assignedLogin.token});
  assert.equal(assignedHistoryWithoutViewAll.items.length,0,"ticket history hides colleague tickets without tickets.view_all");
  await call("/tickets/"+transferTicket.id+"/comments",{method:"POST",token:login.token,expected:201,body:{body:"Peer ticket visibility regression comment"}});
  const peerProcurementRequest=await call("/procurement",{method:"POST",token:assignedLogin.token,expected:201,body:{itemName:"CI peer procurement visibility",quantity:1,objectId:object.id,ticketId:ticket.id,reason:"Verify procurement scope permissions"}});
  await call("/procurement/"+peerProcurementRequest.id,{method:"PATCH",token:login.token,body:{status:"ready_for_pickup",pickupLocation:"CI office",responsibleName:"CI manager"}});
  const restrictedProcurementRequest=await call("/procurement",{method:"POST",token:login.token,expected:201,body:{itemName:"CI restricted procurement visibility",quantity:1,objectId:restrictedObject.id,reason:"Must remain hidden outside object scope"}});
  const procurementNotificationDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  let peerProcurementNotificationId;
  let restrictedProcurementNotificationId;
  try{
    const peerNotification=await procurementNotificationDb.query("SELECT id FROM notifications WHERE organization_id=$1 AND entity_type='procurement' AND entity_id=$2 AND user_id IS NULL ORDER BY created_at DESC LIMIT 1",[initialized.organization.id,peerProcurementRequest.id]);
    const restrictedNotification=await procurementNotificationDb.query("SELECT id FROM notifications WHERE organization_id=$1 AND entity_type='procurement' AND entity_id=$2 AND user_id IS NULL ORDER BY created_at DESC LIMIT 1",[initialized.organization.id,restrictedProcurementRequest.id]);
    peerProcurementNotificationId=peerNotification.rows[0].id;
    restrictedProcurementNotificationId=restrictedNotification.rows[0].id;
  }finally{await procurementNotificationDb.end();}

  const notificationVisibilityDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  let peerTicketNotificationId;
  try{
    const notification=await notificationVisibilityDb.query(
      "INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) VALUES($1,NULL,$2,$3,'ticket',$4) RETURNING id",
      [initialized.organization.id,"Peer ticket visibility regression","Shared ticket notice",transferTicket.id]
    );
    peerTicketNotificationId=notification.rows[0].id;
  }finally{await notificationVisibilityDb.end();}
  const feedbackWithoutViewAll=await call("/feedback",{token:assignedLogin.token});
  assert.equal(feedbackWithoutViewAll.items.some(item=>item.entity_id===transferTicket.id),false,"feedback inbox respects ticket visibility");
  const notificationsWithoutViewAll=await call("/notifications",{token:assignedLogin.token});
  assert.equal(notificationsWithoutViewAll.items.some(item=>item.id===peerTicketNotificationId),false,"shared ticket notifications respect ticket visibility");
  await call("/notifications/"+peerTicketNotificationId+"/read",{method:"PATCH",token:assignedLogin.token,expected:404});
  const enableEmployeeViewAllDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await enableEmployeeViewAllDb.query(
      "UPDATE memberships SET permissions=permissions||'{\"tickets.view_all\":true}'::jsonb,permissions_customized=true WHERE organization_id=$1 AND user_id=$2",
      [initialized.organization.id,assignedEmployeeId]
    );
  }finally{await enableEmployeeViewAllDb.end();}
  const assignedTicketsWithViewAll=await call("/tickets",{token:assignedLogin.token});
  const assignedReportWithViewAll=await call("/reports/summary?from="+reportDate+"&to="+reportDate,{token:assignedLogin.token});
  assert.ok(assignedReportWithViewAll.total>assignedReportWithoutViewAll.total,"reports include team tickets only when tickets.view_all is granted");
  assert.ok(assignedTicketsWithViewAll.items.some(item=>item.id===transferTicket.id),"employee with tickets.view_all can see colleague tickets");
  await call("/tickets/"+transferTicket.id+"/reports",{method:"POST",token:assignedLogin.token,expected:403,body:{workDone:"Peer task report",resolutionType:"fixed_onsite"}});
  const assignedObjectWithViewAll=await call("/objects/"+object.id,{token:assignedLogin.token});
  assert.ok(assignedObjectWithViewAll.tickets.some(item=>item.id===transferTicket.id),"object ticket list honors tickets.view_all");
  const assignedHistoryWithViewAll=await call("/tickets/"+transferTicket.id+"/history",{token:assignedLogin.token});
  assert.ok(assignedHistoryWithViewAll.items.length>0,"ticket history honors tickets.view_all");
  const feedbackWithViewAll=await call("/feedback",{token:assignedLogin.token});
  assert.ok(feedbackWithViewAll.items.some(item=>item.entity_id===transferTicket.id),"feedback inbox honors tickets.view_all");
  const notificationsWithViewAll=await call("/notifications",{token:assignedLogin.token});
  assert.ok(notificationsWithViewAll.items.some(item=>item.id===peerTicketNotificationId),"shared ticket notifications honor tickets.view_all");
  await call("/notifications/"+peerTicketNotificationId+"/read",{method:"PATCH",token:assignedLogin.token});
  const revokeBaseTicketViewDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await revokeBaseTicketViewDb.query(
      "UPDATE memberships SET permissions=permissions-'tickets.view' WHERE organization_id=$1 AND user_id=$2",
      [initialized.organization.id,assignedEmployeeId]
    );
  }finally{await revokeBaseTicketViewDb.end();}
  const objectWithoutBaseTicketView=await call("/objects/"+object.id,{token:assignedLogin.token});
  assert.equal(objectWithoutBaseTicketView.tickets.some(item=>item.id===transferTicket.id),false,"tickets.view_all alone does not bypass the base tickets.view permission");
  const notificationsWithoutBaseTicketView=await call("/notifications",{token:assignedLogin.token});
  assert.equal(notificationsWithoutBaseTicketView.items.some(item=>item.id===peerTicketNotificationId),false,"tickets.view_all alone does not expose ticket notifications without tickets.view");
  const feedbackWithoutBaseTicketView=await call("/feedback",{token:assignedLogin.token});
  assert.equal(feedbackWithoutBaseTicketView.items.some(item=>item.entity_id===transferTicket.id),false,"tickets.view_all alone does not expose ticket feedback without tickets.view");
  const restoreBaseTicketViewDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await restoreBaseTicketViewDb.query(
      "UPDATE memberships SET permissions=permissions||'{\"tickets.view\":true}'::jsonb WHERE organization_id=$1 AND user_id=$2",
      [initialized.organization.id,assignedEmployeeId]
    );
  }finally{await restoreBaseTicketViewDb.end();}


  // Object-scoped document endpoints must reject users who have document permissions
  // but do not have access to the target object.
  const scopePermissionsDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await scopePermissionsDb.query(
      `UPDATE memberships SET permissions=permissions || $1::jsonb
       WHERE organization_id=$2 AND user_id=$3`,
      [JSON.stringify({"documents.view":true,"documents.upload":true,"documents.delete":true}),initialized.organization.id,assignedEmployeeId]
    );
  }finally{await scopePermissionsDb.end();}
  const restrictedDocumentForm=new FormData();
  restrictedDocumentForm.append("file",new Blob(["restricted object document"],{type:"text/plain"}),"restricted-object.txt");
  const restrictedDocumentUpload=await fetch(base+`/objects/${restrictedObject.id}/documents`,{
    method:"POST",headers:{Authorization:`Bearer ${login.token}`},body:restrictedDocumentForm
  });
  const restrictedDocument=await restrictedDocumentUpload.json();
  assert.equal(restrictedDocumentUpload.status,201,"admin can upload a document to the restricted object");
  await call(`/objects/${restrictedObject.id}/documents`,{token:assignedLogin.token,expected:404});
  await call(`/objects/${restrictedObject.id}/documents/${restrictedDocument.id}/download`,{token:assignedLogin.token,expected:404});
  await call(`/objects/${restrictedObject.id}/documents/${restrictedDocument.id}`,{method:"DELETE",token:assignedLogin.token,expected:404});
  const unauthorizedDocumentForm=new FormData();
  unauthorizedDocumentForm.append("file",new Blob(["must not be stored"],{type:"text/plain"}),"unauthorized.txt");
  const unauthorizedDocumentUpload=await fetch(base+`/objects/${restrictedObject.id}/documents`,{
    method:"POST",headers:{Authorization:`Bearer ${assignedLogin.token}`},body:unauthorizedDocumentForm
  });
  assert.equal(unauthorizedDocumentUpload.status,404,"document upload is denied without object access");
  await call(`/tickets/${restrictedTicket.id}/assignee`,{method:"PATCH",token:login.token,expected:400,body:{assigneeId:assignedEmployeeId}});
  await call(`/tickets/${restrictedTicket.id}/transfer-offers`,{method:"POST",token:assignedLogin.token,expected:403,body:{targetUserId:workerOne.user.id,message:"Attempt transfer without object access"}});
  const testGroup=await call("/customer-groups",{method:"POST",token:login.token,expected:201,body:{name:"CI customer folder"}});
  assert.ok(testGroup.id,"customer group folder is created");
  assert.ok((await call("/customer-groups",{token:login.token})).items.some(group=>group.id===testGroup.id),"customer folder appears in the organization list");
  const visibleCustomer=await call("/customers",{method:"POST",token:login.token,expected:201,body:{name:"CI visible customer",legalName:"CI Visible LLC",groupId:testGroup.id}});
  assert.equal((await call("/customers",{token:login.token})).items.find(item=>item.id===visibleCustomer.id).group_id,testGroup.id,"customer is assigned to its selected folder");
  const hiddenCustomer=await call("/customers",{method:"POST",token:login.token,expected:201,body:{name:"CI hidden customer",legalName:"CI Hidden LLC"}});
  await call("/customer-groups/"+testGroup.id,{method:"PATCH",token:login.token,body:{name:"CI renamed folder"}});
  assert.equal((await call("/customer-groups",{token:login.token})).items.find(group=>group.id===testGroup.id).name,"CI renamed folder","customer folder can be renamed");
  await call("/objects",{method:"POST",token:login.token,expected:201,body:{name:"CI inaccessible linked customer object",customerId:visibleCustomer.id}});
  const customerScopeDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await customerScopeDb.query("UPDATE objects SET customer_id=$1 WHERE organization_id=$2 AND id=$3",[visibleCustomer.id,initialized.organization.id,object.id]);
    await customerScopeDb.query("UPDATE objects SET customer_id=$1 WHERE organization_id=$2 AND id=$3",[hiddenCustomer.id,initialized.organization.id,restrictedObject.id]);
  }finally{await customerScopeDb.end();}
  const visibleCustomerContact=await call(`/customers/${visibleCustomer.id}/contacts`,{method:"POST",token:login.token,expected:201,body:{fullName:"Visible Customer Contact",position:"Dispatcher"}});
  const objectResponsibleDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{await objectResponsibleDb.query("INSERT INTO object_responsibles(organization_id,object_id,contact_id) VALUES($1,$2,$3)",[initialized.organization.id,object.id,visibleCustomerContact.id]);}
  finally{await objectResponsibleDb.end();}
  const ticketWithContacts=await call("/tickets",{method:"POST",token:login.token,expected:201,body:{title:"CI ticket with contacts",objectId:object.id,requesterName:"CI Reporter",requesterPhone:"+37120000000",responsibleContactId:visibleCustomerContact.id}});
  assert.equal(ticketWithContacts.requester_name,"CI Reporter","ticket stores the requester's full name");
  assert.equal(ticketWithContacts.requester_phone,"+37120000000","ticket stores the requester's phone number");
  assert.equal(ticketWithContacts.responsible_name,"Visible Customer Contact","ticket stores the selected object's responsible contact");
  assert.equal(ticketWithContacts.responsible_phone,null,"ticket preserves a missing responsible phone as null");
  const customerAuditDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    const customerEvents=await customerAuditDb.query(
      "SELECT actor_id,action,entity_id,details FROM activity_log WHERE organization_id=$1 AND entity_type='customer' AND entity_id=$2 AND action IN ('customer.created','customer.contact_created') ORDER BY created_at",
      [initialized.organization.id,visibleCustomer.id]
    );
    assert.deepEqual(customerEvents.rows.map(row=>row.action),["customer.created","customer.contact_created"],"customer and responsible contact creation are recorded in history");
    assert.ok(customerEvents.rows.every(row=>row.actor_id===login.user.id),"customer history records the acting administrator");
    assert.equal(customerEvents.rows[0].details.name,visibleCustomer.name,"customer history records the customer name");
    assert.equal(customerEvents.rows[1].details.contactId,visibleCustomerContact.id,"contact history links the created responsible person");
  }finally{await customerAuditDb.end();}
  const assignedCustomers=await call("/customers",{token:assignedLogin.token});
  const visibleCustomerForEmployee=assignedCustomers.items.find(customer=>customer.id===visibleCustomer.id);
  assert.ok(visibleCustomerForEmployee,"employee can see a customer linked to an accessible object");
  assert.equal(visibleCustomerForEmployee.objects_count,1,"customer object count includes only accessible objects");
  assert.deepEqual(visibleCustomerForEmployee.objects.map(item=>item.id),[object.id],"customer object list excludes inaccessible objects");
  assert.equal(assignedCustomers.items.some(customer=>customer.id===hiddenCustomer.id),false,"customers linked only to inaccessible objects are hidden");
  await call("/customer-groups/"+testGroup.id,{method:"DELETE",token:login.token});
  assert.equal((await call("/customer-groups",{token:login.token})).items.some(group=>group.id===testGroup.id),false,"soft-deleted customer folder is hidden from the active list");
  assert.equal((await call("/customers",{token:login.token})).items.find(customer=>customer.id===visibleCustomer.id).group_id,testGroup.id,"soft-deleting a folder preserves its customer links");
  const folderTrash=(await call("/trash",{token:login.token})).items.find(item=>item.entity_type==="customer_group"&&item.entity_id===testGroup.id);
  assert.ok(folderTrash,"deleted customer folder appears in the recycle bin");
  await call("/trash/"+folderTrash.id+"/restore",{method:"POST",token:login.token});
  assert.ok((await call("/customer-groups",{token:login.token})).items.some(group=>group.id===testGroup.id),"restoring a folder returns it to the active list");
  await call("/customer-groups/"+testGroup.id,{method:"DELETE",token:login.token});
  const folderTrashAgain=(await call("/trash",{token:login.token})).items.find(item=>item.entity_type==="customer_group"&&item.entity_id===testGroup.id);
  await call("/trash/"+folderTrashAgain.id,{method:"DELETE",token:login.token,body:{confirmationName:"CI renamed folder"}});
  assert.equal((await call("/customers",{token:login.token})).items.find(customer=>customer.id===visibleCustomer.id).group_id,null,"permanent folder deletion detaches customers without deleting them");
  await call(`/customers/${hiddenCustomer.id}/contacts`,{method:"POST",token:assignedLogin.token,expected:404,body:{fullName:"Unauthorized Contact"}});
  await call("/objects",{method:"POST",token:assignedLogin.token,expected:400,body:{name:"Unauthorized customer object",customerId:hiddenCustomer.id}});
  await call("/settings/role-object-access",{method:"PUT",token:login.token,body:{role:"manager",restricted:true,objectIds:[object.id]}});
  const scopedManagerLogin=await call("/auth/login",{method:"POST",body:{organizationSlug:slug,login:"scoped-manager@example.invalid",password:"Scoped-Manager-Password-2026!"}});
  const managerProcurementWithoutViewAll=await call("/procurement",{token:scopedManagerLogin.token});
  assert.equal(managerProcurementWithoutViewAll.items.some(item=>item.id===peerProcurementRequest.id),false,"manager role alone does not grant team-wide procurement visibility");
  const managerProcurementNotificationsWithoutViewAll=await call("/notifications",{token:scopedManagerLogin.token});
  assert.equal(managerProcurementNotificationsWithoutViewAll.items.some(item=>item.id===peerProcurementNotificationId),false,"shared procurement notifications respect procurement.view_all");
  await call("/notifications/"+peerProcurementNotificationId+"/read",{method:"PATCH",token:scopedManagerLogin.token,expected:404});
  await call("/procurement/"+peerProcurementRequest.id+"/confirm-received",{method:"POST",token:scopedManagerLogin.token,expected:409});
  const managerTicketsWithoutViewAll=await call("/tickets",{token:scopedManagerLogin.token});
  assert.equal(managerTicketsWithoutViewAll.items.some(item=>item.id===ticket.id),false,"manager role alone does not grant team-wide ticket visibility");
  const managerWorkloadWithoutViewAll=await call("/team/workload",{token:scopedManagerLogin.token});
  assert.equal(managerWorkloadWithoutViewAll.items.find(person=>person.id===assignedEmployeeId).active,0,"users.view without tickets.view_all does not reveal team ticket counts");
  const managerHistoryWithoutViewAll=await call("/tickets/"+ticket.id+"/history",{token:scopedManagerLogin.token});
  assert.equal(managerHistoryWithoutViewAll.items.length,0,"manager ticket history is empty without tickets.view_all");
  const enableManagerViewAllDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await enableManagerViewAllDb.query(
      "UPDATE memberships SET permissions=permissions||'{\"tickets.view_all\":true}'::jsonb WHERE organization_id=$1 AND user_id=$2",
      [initialized.organization.id,scopedManagerId]
    );
  }finally{await enableManagerViewAllDb.end();}
  const enableManagerProcurementViewAllDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await enableManagerProcurementViewAllDb.query("UPDATE memberships SET permissions=permissions||'{\"procurement.view_all\":true}'::jsonb WHERE organization_id=$1 AND user_id=$2",[initialized.organization.id,scopedManagerId]);
  }finally{await enableManagerProcurementViewAllDb.end();}
  const managerProcurementWithViewAll=await call("/procurement",{token:scopedManagerLogin.token});
  assert.ok(managerProcurementWithViewAll.items.some(item=>item.id===peerProcurementRequest.id),"manager with procurement.view_all can see team requests");
  assert.equal(managerProcurementWithViewAll.items.some(item=>item.id===restrictedProcurementRequest.id),false,"procurement.view_all does not bypass object-level access restrictions");
  const managerProcurementNotificationsWithViewAll=await call("/notifications",{token:scopedManagerLogin.token});
  assert.ok(managerProcurementNotificationsWithViewAll.items.some(item=>item.id===peerProcurementNotificationId),"team procurement notifications honor procurement.view_all");
  assert.equal(managerProcurementNotificationsWithViewAll.items.some(item=>item.id===restrictedProcurementNotificationId),false,"procurement notifications preserve object-level restrictions");
  await call("/notifications/"+peerProcurementNotificationId+"/read",{method:"PATCH",token:scopedManagerLogin.token});
  const receivedByManager=await call("/procurement/"+peerProcurementRequest.id+"/confirm-received",{method:"POST",token:scopedManagerLogin.token});
  assert.equal(receivedByManager.status,"received","procurement.receive plus procurement.view_all allows receiving a colleague's request");
  const procurementAuditDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    const procurementEvents=await procurementAuditDb.query(
      "SELECT actor_id,action,details FROM activity_log WHERE organization_id=$1 AND entity_type='procurement' AND entity_id=$2 AND action IN ('procurement.request_created','procurement.status_changed','procurement.received_confirmed') ORDER BY created_at",
      [initialized.organization.id,peerProcurementRequest.id]
    );
    assert.deepEqual(procurementEvents.rows.map(row=>row.action),["procurement.request_created","procurement.status_changed","procurement.received_confirmed"],"procurement request, decision and receipt are all recorded in order");
    assert.equal(procurementEvents.rows[0].actor_id,assignedLogin.user.id,"procurement creation history identifies the requester");
    assert.equal(procurementEvents.rows[0].details.itemName,"CI peer procurement visibility","procurement creation history records the item");
    assert.equal(procurementEvents.rows[1].actor_id,login.user.id,"procurement status history identifies the reviewer");
    assert.equal(procurementEvents.rows[1].details.status,"ready_for_pickup","procurement status history records the new status");
    assert.equal(procurementEvents.rows[2].actor_id,scopedManagerLogin.user.id,"procurement receipt history identifies the confirmer");
  }finally{await procurementAuditDb.end();}
  const managerTicketsWithViewAll=await call("/tickets",{token:scopedManagerLogin.token});
  assert.ok(managerTicketsWithViewAll.items.some(item=>item.id===ticket.id),"manager with tickets.view_all can see team tickets");
  await call("/tickets/"+ticket.id+"/reports",{method:"POST",token:scopedManagerLogin.token,expected:403,body:{workDone:"Peer task report",resolutionType:"fixed_onsite"}});
  const enableManagerReportAnyDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await enableManagerReportAnyDb.query("UPDATE memberships SET permissions=permissions||'{\"tickets.report_any\":true}'::jsonb WHERE organization_id=$1 AND user_id=$2",[initialized.organization.id,scopedManagerId]);
  }finally{await enableManagerReportAnyDb.end();}
  const managerPeerReport=await call("/tickets/"+ticket.id+"/reports",{method:"POST",token:scopedManagerLogin.token,expected:201,body:{workDone:"Peer task report after permission grant",resolutionType:"fixed_onsite"}});
  assert.ok(managerPeerReport.id,"tickets.report_any grants report submission on a colleague ticket");
  assert.equal(managerTicketsWithViewAll.items.some(item=>item.id===restrictedTicket.id),false,"tickets.view_all does not bypass object-level access restrictions");
  const revokeProcurementBaseViewDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await revokeProcurementBaseViewDb.query("UPDATE memberships SET permissions=permissions-'procurement.view' WHERE organization_id=$1 AND user_id=$2",[initialized.organization.id,scopedManagerId]);
  }finally{await revokeProcurementBaseViewDb.end();}
  await call("/procurement",{token:scopedManagerLogin.token,expected:403});
  const procurementNotificationsWithoutBaseView=await call("/notifications",{token:scopedManagerLogin.token});
  assert.equal(procurementNotificationsWithoutBaseView.items.some(item=>item.id===peerProcurementNotificationId),false,"procurement.view_all alone does not bypass procurement.view");
  const restoreProcurementBaseViewDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await restoreProcurementBaseViewDb.query("UPDATE memberships SET permissions=permissions||'{\"procurement.view\":true}'::jsonb WHERE organization_id=$1 AND user_id=$2",[initialized.organization.id,scopedManagerId]);
  }finally{await restoreProcurementBaseViewDb.end();}
  const managerWorkloadWithViewAll=await call("/team/workload",{token:scopedManagerLogin.token});
  assert.ok(managerWorkloadWithViewAll.items.find(person=>person.id===assignedEmployeeId).active>0,"tickets.view_all enables team workload counts within object scope");
  await call("/tickets/"+ticket.id+"/history",{token:scopedManagerLogin.token});
  const revokeManagerViewAllDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await revokeManagerViewAllDb.query(
      "UPDATE memberships SET permissions=permissions-'tickets.view_all' WHERE organization_id=$1 AND user_id=$2",
      [initialized.organization.id,scopedManagerId]
    );
  }finally{await revokeManagerViewAllDb.end();}
  const managerTicketsAfterRevoke=await call("/tickets",{token:scopedManagerLogin.token});
  assert.equal(managerTicketsAfterRevoke.items.some(item=>item.id===ticket.id),false,"revoking tickets.view_all removes manager team-wide visibility");
  const managerWorkloadAfterRevoke=await call("/team/workload",{token:scopedManagerLogin.token});
  assert.equal(managerWorkloadAfterRevoke.items.find(person=>person.id===assignedEmployeeId).active,0,"revoking tickets.view_all hides team ticket counts");
  const managerHistoryAfterRevoke=await call("/tickets/"+ticket.id+"/history",{token:scopedManagerLogin.token});
  assert.equal(managerHistoryAfterRevoke.items.length,0,"revoking tickets.view_all hides manager ticket history");
  const assignablePermissionTicket=await call("/tickets",{method:"POST",token:login.token,expected:201,body:{title:"CI assignable permission",description:"Verify custom role assignment eligibility",objectId:object.id,priority:"normal"}});
  const assignedToCustomManager=await call("/tickets/"+assignablePermissionTicket.id+"/assignee",{method:"PATCH",token:login.token,body:{assigneeId:scopedManagerId}});
  assert.equal(assignedToCustomManager.assignee_id,scopedManagerId,"a manager can be assigned work when tickets.claim is explicitly granted");
  const delegatedPermissionsDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await delegatedPermissionsDb.query(
      "UPDATE memberships SET permissions=permissions||$1::jsonb WHERE organization_id=$2 AND user_id=$3",
      [JSON.stringify({"users.manage_permissions":true}),initialized.organization.id,scopedManagerId]
    );
  }finally{await delegatedPermissionsDb.end();}
  await call("/users/"+initialized.user.id+"/active",{method:"PATCH",token:scopedManagerLogin.token,expected:403,body:{isActive:false}});
  await call("/users/"+initialized.user.id+"/permissions",{method:"PATCH",token:scopedManagerLogin.token,expected:403,body:{role:"manager",permissions:{"tickets.view":true}}});
  await call("/users/"+initialized.user.id+"/object-access",{method:"PUT",token:scopedManagerLogin.token,expected:400,body:{restricted:true,overrideEnabled:true,objectIds:[]}});
  await call("/settings/role-permissions",{method:"PUT",token:scopedManagerLogin.token,expected:403,body:{role:"manager",permissions:{"tickets.view":true}}});
  await call("/settings/role-object-access",{method:"PUT",token:scopedManagerLogin.token,expected:403,body:{role:"manager",restricted:false,objectIds:[]}});
  await call(`/users/${scopedManagerId}/permissions`,{method:"PATCH",token:scopedManagerLogin.token,expected:403,body:{permissions:{"tickets.view":true}}});
  await call(`/users/${scopedManagerId}/object-access`,{method:"PUT",token:scopedManagerLogin.token,expected:403,body:{restricted:false,overrideEnabled:true,objectIds:[]}});
  const ticketLinkedRequest=await call("/procurement",{method:"POST",token:login.token,expected:201,body:{itemName:"Ticket-linked restricted spare part",quantity:1,unit:"шт.",ticketId:restrictedTicket.id,reason:"Verify ticket object scope"}});
  const managerProcurement=await call("/procurement",{token:scopedManagerLogin.token});
  assert.equal(managerProcurement.items.some(item=>item.id===ticketLinkedRequest.id),false,"manager object scope also applies through a linked ticket when procurement object_id is null");
  await call("/procurement/"+ticketLinkedRequest.id,{method:"PATCH",token:scopedManagerLogin.token,expected:404,body:{status:"under_review"}});
  const managerNotices=await call("/notifications",{token:scopedManagerLogin.token});
  assert.equal(managerNotices.items.some(item=>item.entity_type==="procurement"&&item.entity_id===ticketLinkedRequest.id),false,"ticket-linked procurement notification respects manager object scope");
  const adminTicketNotice=(await call("/notifications",{token:login.token})).items.find(item=>item.entity_type==="procurement"&&item.entity_id===ticketLinkedRequest.id);
  assert.ok(adminTicketNotice,"admin receives ticket-linked procurement notification");
  await call("/notifications/"+adminTicketNotice.id+"/read",{method:"PATCH",token:scopedManagerLogin.token,expected:404});
  const managerTemplate=await call("/settings/role-permissions?role=manager",{token:login.token});
  assert.equal(managerTemplate.permissions["procurement.review"],true,"manager role template contains its default procurement permission");
  const restrictedManagerTemplate={...managerTemplate.permissions,"procurement.review":false};
  await call("/settings/role-permissions",{method:"PUT",token:login.token,body:{role:"manager",permissions:restrictedManagerTemplate}});
  const managerAfterTemplate=await call("/auth/me",{token:scopedManagerLogin.token});
  assert.equal(managerAfterTemplate.permissions["procurement.review"],false,"role template changes propagate to users without individual overrides");
  const managerIndividualPermissions={...restrictedManagerTemplate,"procurement.review":true};
  await call("/users/"+scopedManagerId+"/permissions",{method:"PATCH",token:login.token,body:{role:"manager",permissions:managerIndividualPermissions}});
  const managerAfterIndividual=await call("/auth/me",{token:scopedManagerLogin.token});
  assert.equal(managerAfterIndividual.permissions["procurement.review"],true,"individual permission override is applied");
  const stricterManagerTemplate={...restrictedManagerTemplate,"tickets.create":false};
  await call("/settings/role-permissions",{method:"PUT",token:login.token,body:{role:"manager",permissions:stricterManagerTemplate}});
  const managerAfterSecondTemplate=await call("/auth/me",{token:scopedManagerLogin.token});
  assert.equal(managerAfterSecondTemplate.permissions["procurement.review"],true,"later role template changes do not overwrite individual overrides");
  assert.equal(managerAfterSecondTemplate.permissions["tickets.create"],true,"individual permission map remains intact after role template update");
  const claimableTicket=await call("/tickets",{method:"POST",token:login.token,expected:201,body:{
    title:"CI self-claim ticket",description:"Verify employee self-assignment",objectId:object.id,priority:"normal"
  }});
  const claimedTicket=await call("/tickets/"+claimableTicket.id+"/claim",{method:"POST",token:assignedLogin.token});
  assert.equal(claimedTicket.status,"accepted","employee can claim an unassigned ticket without a JSON body");
  assert.equal(claimedTicket.assignee_id,assignedLogin.user.id,"claimed ticket is assigned to the employee");
  await call("/tickets/"+claimableTicket.id+"/claim",{method:"POST",token:assignedLogin.token,expected:409});
  const claimNotificationDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    const claimNotice=await claimNotificationDb.query(
      "SELECT category FROM notifications WHERE organization_id=$1 AND entity_type='ticket' AND entity_id=$2 AND title='Назначена заявка' ORDER BY created_at DESC LIMIT 1",
      [initialized.organization.id,claimableTicket.id]
    );
    assert.equal(claimNotice.rows[0]?.category,"ticket_assigned","claiming a ticket creates a ticket-assigned notification");
  }finally{await claimNotificationDb.end();}
  await call("/tickets/"+claimableTicket.id+"/status",{method:"PATCH",token:login.token,body:{status:"in_progress"}});
  const statusNotificationDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    const statusNotice=await statusNotificationDb.query(
      "SELECT category FROM notifications WHERE organization_id=$1 AND entity_type='ticket' AND entity_id=$2 AND title='Изменён статус заявки' ORDER BY created_at DESC LIMIT 1",
      [initialized.organization.id,claimableTicket.id]
    );
    assert.equal(statusNotice.rows[0]?.category,"ticket_status","manual ticket status changes create a status notification");
  }finally{await statusNotificationDb.end();}
  const restrictedProcurement=await call("/procurement",{method:"POST",token:login.token,expected:201,body:{
    itemName:"Restricted object spare part",quantity:1,unit:"шт.",objectId:restrictedObject.id,reason:"Access scope test"
  }});
  const employeeNoticesBeforeReview=await call("/notifications",{token:assignedLogin.token});
  assert.equal(employeeNoticesBeforeReview.items.some(item=>item.entity_type==="procurement"&&item.entity_id===restrictedProcurement.id),false,"shared procurement notifications respect object scope and requester visibility");
  const restrictedProcurementNotice=(await call("/notifications",{token:login.token})).items.find(item=>item.entity_type==="procurement"&&item.entity_id===restrictedProcurement.id);
  assert.ok(restrictedProcurementNotice,"request creator receives shared procurement notification");
  await call("/notifications/"+restrictedProcurementNotice.id+"/read",{method:"PATCH",token:assignedLogin.token,expected:404});
  await call("/procurement/"+restrictedProcurement.id,{method:"PATCH",token:login.token,body:{
    status:"ready_for_pickup",pickupLocation:"Main office"
  }});
  await call("/procurement/"+restrictedProcurement.id+"/confirm-received",{method:"POST",token:assignedLogin.token,expected:409});
  const employeeProcurement=await call("/procurement",{method:"POST",token:assignedLogin.token,expected:201,body:{
    itemName:"Assigned object replacement part",quantity:1,unit:"шт.",objectId:object.id,reason:"Own request confirmation test"
  }});
  await call("/procurement/"+employeeProcurement.id,{method:"PATCH",token:login.token,body:{
    status:"ready_for_pickup",pickupLocation:"ServiceFlow office"
  }});
  const employeeReceived=await call("/procurement/"+employeeProcurement.id+"/confirm-received",{method:"POST",token:assignedLogin.token});
  assert.equal(employeeReceived.status,"received","employee can confirm their own ready equipment request");
  const assignedMaintenance=await call("/maintenance/plans",{method:"POST",token:login.token,expected:201,body:{
    objectId:object.id,title:"Assigned employee inspection",intervalDays:30,nextDueAt:"2027-02-01",assignedTo:assignedEmployeeId
  }});
  const employeeMaintenance=await call("/maintenance/plans",{token:assignedLogin.token});
  assert.ok(employeeMaintenance.items.some(item=>item.id===assignedMaintenance.id),"assigned employee sees their maintenance plan");
  const maintenanceNotices=await call("/notifications",{token:assignedLogin.token});
  const assignmentNotice=maintenanceNotices.items.find(item=>item.entity_type==="maintenance_plan"&&item.entity_id===assignedMaintenance.id);
  assert.ok(assignmentNotice,"assigned employee receives a scoped maintenance notification");
  await call("/notifications/"+assignmentNotice.id+"/read",{method:"PATCH",token:assignedLogin.token});
  await call("/maintenance/plans/"+assignedMaintenance.id+"/complete",{method:"POST",token:assignedLogin.token,expected:201,body:{workDone:"Employee completed inspection"}});
  const maintenanceObjectAccessDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await maintenanceObjectAccessDb.query(
      "INSERT INTO user_object_access(organization_id,user_id,object_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
      [initialized.organization.id,workerTwo.user.id,object.id]
    );
  }finally{await maintenanceObjectAccessDb.end();}
  const privateMaintenance=await call("/maintenance/plans",{method:"POST",token:login.token,expected:201,body:{
    objectId:object.id,title:"Private colleague maintenance",intervalDays:30,nextDueAt:"2027-03-01",assignedTo:workerTwo.user.id
  }});
  await call("/maintenance/plans/"+privateMaintenance.id+"/complete",{method:"POST",token:login.token,expected:201,body:{workDone:"Private colleague inspection"}});
  const maintenanceScopeDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await maintenanceScopeDb.query(
      "INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) VALUES($1,NULL,'Private maintenance notice','Must stay hidden','maintenance_plan',$2)",
      [initialized.organization.id,privateMaintenance.id]
    );
  }finally{await maintenanceScopeDb.end();}
  const hiddenMaintenanceVisits=await call("/maintenance/plans/"+privateMaintenance.id+"/visits",{token:assignedLogin.token});
  assert.equal(hiddenMaintenanceVisits.items.length,0,"employee cannot view visits for a plan assigned to another employee");
  const noticesWithoutPrivateMaintenance=await call("/notifications",{token:assignedLogin.token});
  assert.equal(noticesWithoutPrivateMaintenance.items.some(item=>item.entity_id===privateMaintenance.id),false,"shared maintenance notices respect plan assignment visibility");
  const privateMaintenanceNoticeDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  let privateMaintenanceNoticeId;
  try{
    const notice=await privateMaintenanceNoticeDb.query("SELECT id FROM notifications WHERE organization_id=$1 AND entity_type='maintenance_plan' AND entity_id=$2 AND user_id IS NULL",[initialized.organization.id,privateMaintenance.id]);
    privateMaintenanceNoticeId=notice.rows[0].id;
  }finally{await privateMaintenanceNoticeDb.end();}
  await call("/notifications/"+privateMaintenanceNoticeId+"/read",{method:"PATCH",token:assignedLogin.token,expected:404});
  const maintenancePermissionDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await maintenancePermissionDb.query(
      "UPDATE memberships SET permissions=jsonb_set(COALESCE(permissions,'{}'::jsonb),'{maintenance.manage}','true'::jsonb,true) WHERE organization_id=$1 AND user_id=$2",
      [initialized.organization.id,workerTwo.user.id]
    );
  }finally{await maintenancePermissionDb.end();}
  const maintenanceManagerPlans=await call("/maintenance/plans",{token:workerTwo.token});
  assert.ok(maintenanceManagerPlans.items.some(item=>item.id===privateMaintenance.id),"employee granted maintenance.manage can see plans assigned to colleagues");
  const maintenanceManagerVisits=await call("/maintenance/plans/"+privateMaintenance.id+"/visits",{token:workerTwo.token});
  assert.equal(maintenanceManagerVisits.items.length,1,"maintenance.manage permission grants access to plan visit history");
  const maintenanceManagerNotices=await call("/notifications",{token:workerTwo.token});
  assert.ok(maintenanceManagerNotices.items.some(item=>item.entity_id===privateMaintenance.id),"maintenance.manage permission grants access to shared plan notifications");
  await call("/notifications/"+privateMaintenanceNoticeId+"/read",{method:"PATCH",token:workerTwo.token});
  await call("/maintenance/plans/"+privateMaintenance.id+"/complete",{method:"POST",token:workerTwo.token,expected:201,body:{workDone:"Employee with maintenance.manage completed colleague inspection"}});
  const maintenanceVisitsAfterManagerCompletion=await call("/maintenance/plans/"+privateMaintenance.id+"/visits",{token:workerTwo.token});
  assert.equal(maintenanceVisitsAfterManagerCompletion.items.length,2,"maintenance.manage permission allows completing a colleague-assigned plan");
  await call("/maintenance/plans",{method:"POST",token:login.token,expected:400,body:{objectId:restrictedObject.id,title:"Out of scope assignment",intervalDays:30,nextDueAt:"2027-02-01",assignedTo:assignedEmployeeId}});
  const scopedObjects=await call("/objects",{token:assignedLogin.token});
  assert.deepEqual(scopedObjects.items.map(item=>item.id),[object.id],"restricted employee sees only assigned objects");
  await call(`/objects/${restrictedObject.id}`,{token:assignedLogin.token,expected:404});
  await call(`/objects/${restrictedObject.id}/documents`,{token:assignedLogin.token,expected:404});
  await call("/tickets",{method:"POST",token:assignedLogin.token,expected:400,body:{title:"Unauthorized object ticket",objectId:restrictedObject.id}});
  await call("/procurement",{method:"POST",token:assignedLogin.token,expected:400,body:{itemName:"Unauthorized equipment",quantity:1,objectId:restrictedObject.id,reason:"Access scope test"}});
  await call("/procurement",{method:"POST",token:assignedLogin.token,expected:400,body:{itemName:"Unauthorized ticket equipment",quantity:1,ticketId:restrictedTicket.id,reason:"Access scope test"}});
  const scopedNotifications=await call("/notifications",{token:assignedLogin.token});
  assert.equal(scopedNotifications.items.some(item=>item.entity_id===restrictedObject.id),false,"notifications for unassigned objects are hidden");
  const scopedTickets=await call("/tickets",{token:assignedLogin.token});
  assert.equal(scopedTickets.items.some(item=>item.id===restrictedTicket.id),false,"tickets on unassigned objects are hidden");
  const assignedComments=await call(`/tickets/${ticket.id}/comments`,{token:assignedLogin.token});
  assert.equal(assignedComments.items.length,2,"assigned employee can view both ticket comments created by the smoke test");

  const inheritedScopeSettings=await call("/users/"+(await call("/auth/login",{method:"POST",body:{organizationSlug:slug,login:"outsider@example.invalid",password:"Outsider-CI-Password-2026!"}})).user.id+"/object-access",{token:login.token});
  assert.equal(inheritedScopeSettings.overrideEnabled,false,"users without an individual setting inherit role access");
  await call("/settings/role-object-access",{method:"PUT",token:login.token,body:{role:"employee",restricted:true,objectIds:[object.id]}});
  const roleScope=await call("/settings/role-object-access?role=employee",{token:login.token});
  assert.equal(roleScope.restricted,true,"role-level object restriction is persisted");
  assert.deepEqual(roleScope.objectIds,[object.id],"role-level object assignments are persisted");
  await call("/settings/role-object-access",{method:"PUT",token:login.token,expected:400,body:{role:"employee",restricted:true,objectIds:[restrictedObject.id,"00000000-0000-4000-8000-000000000001"]}});
  const outsiderLogin=await call("/auth/login",{method:"POST",body:{
    organizationSlug:slug,login:"outsider@example.invalid",password:"Outsider-CI-Password-2026!"
  }});
  await call("/users/invitations",{method:"POST",token:outsiderLogin.token,expected:403,body:{email:"manager-invite@example.invalid",fullName:"Unauthorized Manager",role:"manager"}});
  await call("/users/invitations",{method:"POST",token:outsiderLogin.token,expected:403,body:{email:"custom-permissions@example.invalid",fullName:"Unauthorized Custom",role:"employee",permissions:{"tickets.assign":true}}});
  const allowedEmployeeInvite=await call("/users/invitations",{method:"POST",token:outsiderLogin.token,expected:201,body:{email:"employee-invite@example.invalid",fullName:"Allowed Employee",role:"employee"}});
  assert.ok(allowedEmployeeInvite.invitePath,"inviter with users.invite can create a basic employee invitation");
  const roleScopedObjects=await call("/objects",{token:outsiderLogin.token});
  assert.deepEqual(roleScopedObjects.items.map(item=>item.id),[object.id],"role restriction applies to members without an individual override");
  await call(`/objects/${restrictedObject.id}`,{token:outsiderLogin.token,expected:404});
  const outsiderId=(await call("/auth/me",{token:outsiderLogin.token})).id;
  await call("/users/"+outsiderId+"/object-access",{method:"PUT",token:login.token,body:{restricted:false,overrideEnabled:true,objectIds:[]}});
  const individualOverride=await call("/objects",{token:outsiderLogin.token});
  const organizationObjects=await call("/objects",{token:login.token});
  assert.deepEqual(individualOverride.items.map(item=>item.id).sort(),organizationObjects.items.map(item=>item.id).sort(),"an unrestricted individual override restores access to every organization object");
  await call("/users/"+outsiderId+"/object-access",{method:"PUT",token:login.token,body:{restricted:false,overrideEnabled:false,objectIds:[]}});
  const inheritedAgain=await call("/objects",{token:outsiderLogin.token});
  assert.equal(inheritedAgain.items.length,1,"disabling individual override restores the restricted role scope");
  const outsiderTickets=await call("/tickets",{token:outsiderLogin.token});
  const outsiderFeedback=await call("/feedback",{token:outsiderLogin.token});
  assert.equal(outsiderTickets.items.some(item=>item.assignee_id&&item.assignee_id!==outsiderId),false,"employee cannot list tickets assigned to another employee");
  assert.ok(outsiderTickets.items.every(item=>(item.status==="new"&&!item.assignee_id)||item.assignee_id===outsiderId),"employee may only see unassigned new tickets or their own tickets on accessible objects");
  assert.equal(outsiderFeedback.items.some(item=>item.entity_id===ticket.id),false,"feedback inbox must respect ticket visibility");
  await call(`/tickets/${ticket.id}/comments`,{token:outsiderLogin.token,expected:404});
  await call(`/tickets/${ticket.id}/reports`,{token:outsiderLogin.token,expected:404});
  await call(`/tickets/${ticket.id}/comments`,{method:"POST",token:outsiderLogin.token,expected:404,body:{body:"Unauthorized comment"}});
  await call(`/tickets/${ticket.id}/schedule`,{method:"PATCH",token:outsiderLogin.token,expected:404,body:{plannedAt,deadlineAt}});

  const isolatedLogin=await call("/auth/login",{method:"POST",body:{
    organizationSlug:"isolated-ci",login:"isolated@example.invalid",password:"Isolated-CI-Password-2026!"
  }});
  const isolatedTickets=await call("/tickets",{token:isolatedLogin.token});
  const isolatedObjects=await call("/objects",{token:isolatedLogin.token});
  assert.equal(isolatedTickets.items.length,0,"tickets must be isolated by organization");
  assert.equal(isolatedObjects.items.length,0,"objects must be isolated by organization");
  await call(`/objects/${object.id}`,{token:isolatedLogin.token,expected:404});
  await call(`/objects/${object.id}/activity`,{token:isolatedLogin.token,expected:404});
  await call(`/objects/${object.id}/comments`,{method:"POST",token:isolatedLogin.token,expected:404,body:{body:"Cross-organization comment must be rejected"}});
  const foreignMaintenanceVisits=await call(`/maintenance/plans/${maintenancePlan.id}/visits`,{token:isolatedLogin.token});
  assert.equal(foreignMaintenanceVisits.items.length,0,"maintenance visit history is isolated by organization");
  await call(`/tickets/${ticket.id}/schedule`,{method:"PATCH",token:isolatedLogin.token,expected:404,body:{plannedAt,deadlineAt}});
  await call(`/objects/${object.id}/documents`,{token:isolatedLogin.token,expected:404});
  await call(`/objects/${object.id}/documents/${uploaded.id}/download`,{token:isolatedLogin.token,expected:404});
  await call(`/objects/${object.id}/documents/${uploaded.id}`,{method:"DELETE",token:isolatedLogin.token,expected:404});
  const crossOrganizationUploadForm=new FormData();
  crossOrganizationUploadForm.append("file",new Blob(["must remain inaccessible"],{type:"text/plain"}),"cross-organization.txt");
  const crossOrganizationUpload=await fetch(base+`/objects/${object.id}/documents`,{
    method:"POST",headers:{Authorization:`Bearer ${isolatedLogin.token}`},body:crossOrganizationUploadForm
  });
  assert.equal(crossOrganizationUpload.status,404,"document upload is denied across organizations");
  await call(`/users/${assignedEmployeeId}/object-access`,{method:"PUT",token:isolatedLogin.token,expected:404,body:{restricted:true,objectIds:[]}});
  await call("/procurement",{token:isolatedLogin.token,expected:200});
  const isolatedNotifications=await call("/notifications",{token:isolatedLogin.token});
  assert.equal(isolatedNotifications.items.length,0,"notifications from another organization are not visible");
  const isolatedUsers=await call("/users",{token:isolatedLogin.token});
  assert.deepEqual(isolatedUsers.items.map(item=>item.id),[isolatedLogin.user.id],"user directory is restricted to the authenticated organization");
  const isolatedManagerTemplate=await call("/settings/role-permissions?role=manager",{token:isolatedLogin.token});
  assert.equal(isolatedManagerTemplate.permissions["procurement.review"],true,"role permission templates are isolated by organization");
  const isolatedManagerObjectScope=await call("/settings/role-object-access?role=manager",{token:isolatedLogin.token});
  assert.equal(isolatedManagerObjectScope.restricted,false,"role object restrictions are isolated by organization");
  await call("/settings/role-permissions",{method:"PUT",token:isolatedLogin.token,body:{role:"manager",permissions:{"procurement.review":false}}});
  const originalOrganizationTemplate=await call("/settings/role-permissions?role=manager",{token:login.token});
  assert.equal(originalOrganizationTemplate.permissions["procurement.review"],false,"updating a role template in another organization does not change the original organization's template");
  await call("/users/"+assignedEmployeeId+"/permissions",{method:"PATCH",token:isolatedLogin.token,expected:404,body:{permissions:{"tickets.view":true}}});
  await call("/users/"+assignedEmployeeId+"/active",{method:"PATCH",token:isolatedLogin.token,expected:404,body:{isActive:false}});
  await call("/procurement/"+ticketLinkedRequest.id,{method:"PATCH",token:isolatedLogin.token,expected:404,body:{status:"under_review"}});
  await call("/procurement/"+restrictedProcurement.id+"/confirm-received",{method:"POST",token:isolatedLogin.token,expected:409});
  await call("/notifications/"+adminTicketNotice.id+"/read",{method:"PATCH",token:isolatedLogin.token,expected:404});

  const customPermissionInvite=await call("/users/invitations",{method:"POST",token:login.token,expected:201,body:{email:"custom-invite@example.invalid",fullName:"Custom Invite",role:"employee",permissions:{"tickets.assign":true}}});
  const customInvitationToken=new URL("http://serviceflow.local"+customPermissionInvite.invitePath).searchParams.get("token");
  assert.ok(customInvitationToken,"custom invitation includes a one-time token");
  const customInviteAccepted=await call("/users/accept-invitation",{method:"POST",expected:201,body:{token:customInvitationToken,login:"custominvite",password:"x"}});
  const customInviteUser=await call("/auth/me",{token:customInviteAccepted.token});
  assert.equal(customInviteUser.permissions["tickets.assign"],true,"custom invitation permissions are applied");
  assert.equal(customInviteUser.login,"custominvite","invitee chooses their own username");
  await call("/users/accept-invitation",{method:"POST",expected:400,body:{token:customInvitationToken,login:"custominvite-replay",password:"x"}});
  const retryableInvitation=await call("/users/invitations",{method:"POST",token:login.token,expected:201,body:{fullName:"Retryable Invite",role:"employee"}});
  const retryableInvitationToken=new URL("http://serviceflow.local"+retryableInvitation.invitePath).searchParams.get("token");
  await call("/users/accept-invitation",{method:"POST",expected:409,body:{token:retryableInvitationToken,login:"admin",password:"x"}});
  const retryableInviteAccepted=await call("/users/accept-invitation",{method:"POST",expected:201,body:{token:retryableInvitationToken,login:"retryableinvite",password:"x"}});
  assert.equal(retryableInviteAccepted.user.login,"retryableinvite","duplicate username does not consume an otherwise valid invitation");
  const expiredInvitation=await call("/users/invitations",{method:"POST",token:login.token,expected:201,body:{fullName:"Expired Invite",role:"employee"}});
  const expiryDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await expiryDb.query("UPDATE invitations SET expires_at=now()-interval '1 minute' WHERE id=$1 AND organization_id=$2",[expiredInvitation.id,initialized.organization.id]);
  }finally{await expiryDb.end();}
  await call("/users/accept-invitation",{method:"POST",expected:400,body:{token:expiredInvitation.invitePath.split("token=")[1],login:"expiredinvite",password:"x"}});
  const employeeTemplateBeforeInviteTest=await call("/settings/role-permissions?role=employee",{token:login.token});
  const employeeTemplateChanged={...employeeTemplateBeforeInviteTest.permissions,"tickets.assign":false};
  await call("/settings/role-permissions",{method:"PUT",token:login.token,body:{role:"employee",permissions:employeeTemplateChanged}});
  const customInviteUserAfterTemplate=await call("/auth/me",{token:customInviteAccepted.token});
  assert.equal(customInviteUserAfterTemplate.permissions["tickets.assign"],true,"custom invitation permissions remain after role template changes");
  await call("/auth/password",{method:"PATCH",token:login.token,expected:400,body:{currentPassword:"incorrect-current-password",newPassword:"ServiceFlow-New-Password-2026!"}});
  const passwordSessionDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  let sessionVersionsBefore;
  try{
    sessionVersionsBefore=await passwordSessionDb.query("SELECT organization_id,session_version FROM memberships WHERE user_id=$1 ORDER BY organization_id",[login.user.id]);
  }finally{await passwordSessionDb.end();}
  assert.ok(sessionVersionsBefore.rowCount>0,"password owner has at least one organization membership");
  const passwordCookieLogin=await fetch(base+"/auth/login",{
    method:"POST",
    headers:{"Content-Type":"application/json","Origin":authOrigin},
    body:JSON.stringify({organizationSlug:slug,login:"admin",password})
  });
  assert.equal(passwordCookieLogin.status,200,"password-change fixture has a live refresh session");
  const passwordRefreshCookie=(passwordCookieLogin.headers.get("set-cookie")||"").split(";")[0];
  assert.match(passwordRefreshCookie,/^sf_refresh=/);
  await call("/auth/password",{method:"PATCH",token:login.token,body:{currentPassword:password,newPassword:"ServiceFlow-New-Password-2026!"}});
  const refreshAfterPasswordChange=await fetch(base+"/auth/refresh",{
    method:"POST",headers:{Origin:authOrigin,Cookie:passwordRefreshCookie}
  });
  assert.equal(refreshAfterPasswordChange.status,401,"changing a password revokes refresh sessions");
  const passwordSessionVerifyDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    const sessionVersionsAfter=await passwordSessionVerifyDb.query("SELECT organization_id,session_version FROM memberships WHERE user_id=$1 ORDER BY organization_id",[login.user.id]);
    assert.deepEqual(
      sessionVersionsAfter.rows.map(row=>({organization_id:row.organization_id,session_version:row.session_version})),
      sessionVersionsBefore.rows.map(row=>({organization_id:row.organization_id,session_version:row.session_version+1})),
      "changing a password revokes sessions in every organization membership"
    );
  }finally{await passwordSessionVerifyDb.end();}
  await call("/auth/me",{token:login.token,expected:401});
  const reloginAfterPasswordChange=await call("/auth/login",{method:"POST",headers:{"X-Forwarded-For":"198.51.100.42"},body:{organizationSlug:slug,login:"admin",password:"ServiceFlow-New-Password-2026!"}});
  const verifiedNewSession=await call("/auth/me",{token:reloginAfterPasswordChange.token});
  assert.equal(verifiedNewSession.login,"admin","new password creates a valid session after old sessions are revoked");

  // Bounded CI load check: exercise authenticated list endpoints with concurrent clients.
  // This is a regression baseline, not a substitute for production capacity planning.
  const loadPaths=["/tickets","/objects","/notifications"];
  const loadLatencies=[];
  const loadFailures=[];
  const loadStartedAt=performance.now();
  const loadWorkers=20;
  const requestsPerWorker=10;
  await Promise.all(Array.from({length:loadWorkers},async(_,worker)=>{
    for(let request=0;request<requestsPerWorker;request++){
      const path=loadPaths[(worker+request)%loadPaths.length];
      const startedAt=performance.now();
      try{
        const response=await fetch(base+path,{
          headers:{
            Authorization:`Bearer ${reloginAfterPasswordChange.token}`,
            "X-Forwarded-For":"198.51.100.88"
          }
        });
        await response.arrayBuffer();
        loadLatencies.push(performance.now()-startedAt);
        if(response.status!==200)loadFailures.push(`${path}: HTTP ${response.status}`);
      }catch(error){
        loadFailures.push(`${path}: ${error.message}`);
      }
    }
  }));
  const loadDurationMs=performance.now()-loadStartedAt;
  loadLatencies.sort((a,b)=>a-b);
  const loadP95=loadLatencies[Math.min(loadLatencies.length-1,Math.ceil(loadLatencies.length*0.95)-1)];
  assert.equal(loadFailures.length,0,"concurrent authenticated API requests complete successfully: "+loadFailures.slice(0,5).join("; "));
  assert.equal(loadLatencies.length,loadWorkers*requestsPerWorker,"all concurrent API requests are measured");
  assert.ok(loadP95<2500,`API p95 latency under CI load should remain below 2500 ms; got ${loadP95.toFixed(1)} ms`);
  console.log(`ServiceFlow bounded load check passed: ${loadLatencies.length} requests, ${loadWorkers} concurrent workers, p95 ${loadP95.toFixed(1)} ms, ${(loadLatencies.length/(loadDurationMs/1000)).toFixed(1)} req/s.`);

  const rateLimitAddress="198.51.100.77";
  for(let attempt=1;attempt<=10;attempt++){
    const response=await fetch(base+"/auth/login",{
      method:"POST",
      headers:{"Content-Type":"application/json","X-Forwarded-For":rateLimitAddress},
      body:JSON.stringify({organizationSlug:slug,login:"admin",password:"incorrect-rate-limit-test-password"})
    });
    assert.equal(response.status,401,"login attempt "+attempt+" should be processed before the rate limit");
  }
  const rateLimitedLogin=await fetch(base+"/auth/login",{
    method:"POST",
    headers:{"Content-Type":"application/json","X-Forwarded-For":rateLimitAddress},
    body:JSON.stringify({organizationSlug:slug,login:"admin",password:"incorrect-rate-limit-test-password"})
  });
  assert.equal(rateLimitedLogin.status,429,"login is rate-limited after ten attempts from one client IP");
  const healthAfterRateLimit=await fetch(base+"/health");
  assert.equal(healthAfterRateLimit.status,200,"health endpoint remains available when API rate limit is reached");

  const selfAvailabilityDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await selfAvailabilityDb.query(
      "UPDATE memberships SET permissions=permissions-'tickets.view',permissions_customized=true WHERE organization_id=$1 AND user_id=$2",
      [initialized.organization.id,workerOne.user.id]
    );
  }finally{await selfAvailabilityDb.end();}
  await call("/team/availability",{method:"POST",token:workerOne.token,body:{status:"unavailable",reason:"Временная недоступность"}});
  const ownAvailabilityWithoutTicketView=await call("/team/workload",{token:workerOne.token});
  assert.deepEqual(ownAvailabilityWithoutTicketView.items.map(person=>person.id),[workerOne.user.id],"employee can read their own availability without ticket viewing permission");
  assert.equal(ownAvailabilityWithoutTicketView.items[0].availability_status,"unavailable","employee can update their own availability without ticket viewing permission");
  assert.equal(ownAvailabilityWithoutTicketView.items[0].active,0,"ticket workload counts are hidden when ticket viewing permission is absent");

  const availabilityOnlyPermissions={"tickets.view":true,"tickets.transfer":true,"team.availability.manage":true};
  const availabilityOnlyDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    await availabilityOnlyDb.query(
      "UPDATE memberships SET permissions=$1::jsonb,permissions_customized=true WHERE organization_id=$2 AND user_id=$3",
      [JSON.stringify(availabilityOnlyPermissions),initialized.organization.id,availabilityManager.id]
    );
  }finally{await availabilityOnlyDb.end();}
  const availabilityOnlyWorkload=await call("/team/workload",{token:availabilityManagerAccepted.token});
  const availabilityOnlyWorker=availabilityOnlyWorkload.items.find(person=>person.id===workerOne.user.id);
  assert.ok(availabilityOnlyWorker,"team availability manager can see colleagues without users.view");
  assert.equal(availabilityOnlyWorker.active,0,"team availability manager without users.view cannot inspect colleagues' ticket counts");

  const migrationDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    const customManagerPermissions={"tickets.view":true,"users.view":true};
    await migrationDb.query(
      "UPDATE role_permissions SET permissions=$1::jsonb WHERE organization_id=$2 AND role='manager'",
      [JSON.stringify(customManagerPermissions),initialized.organization.id]
    );
    await migrationDb.query(
      "UPDATE memberships SET permissions=$1::jsonb,permissions_customized=false WHERE organization_id=$2 AND user_id=$3",
      [JSON.stringify(customManagerPermissions),initialized.organization.id,availabilityManager.id]
    );
    const availabilityMigration=await fs.readFile(new URL("../migrations/022_staff_availability.sql",import.meta.url),"utf8");
    await migrationDb.query(availabilityMigration);
    await migrationDb.query("UPDATE role_permissions SET permissions=permissions-'tickets.view_all' WHERE organization_id=$1 AND role IN ('manager','employee')",[initialized.organization.id]);
    await migrationDb.query("UPDATE memberships SET permissions=permissions-'tickets.view_all' WHERE organization_id=$1 AND user_id=$2",[initialized.organization.id,availabilityManager.id]);
    const ticketVisibilityMigration=await fs.readFile(new URL("../migrations/024_ticket_view_all_permission.sql",import.meta.url),"utf8");
    await migrationDb.query(ticketVisibilityMigration);
    const migratedTemplate=await migrationDb.query("SELECT permissions->>'tickets.view_all' AS view_all FROM role_permissions WHERE organization_id=$1 AND role='manager'",[initialized.organization.id]);
    const migratedMember=await migrationDb.query("SELECT permissions->>'tickets.view_all' AS view_all FROM memberships WHERE organization_id=$1 AND user_id=$2",[initialized.organization.id,availabilityManager.id]);
    assert.equal(migratedTemplate.rows[0].view_all,"true","ticket visibility migration adds the legacy manager default to role templates");
    const migratedEmployeeTemplate=await migrationDb.query("SELECT permissions->>'tickets.view_all' AS view_all FROM role_permissions WHERE organization_id=$1 AND role='employee'",[initialized.organization.id]);
    assert.equal(migratedEmployeeTemplate.rows[0].view_all,"false","ticket visibility migration explicitly disables team visibility in the employee role template");
    assert.equal(migratedMember.rows[0].view_all,"true","ticket visibility migration preserves legacy manager team visibility");
    await migrationDb.query("UPDATE role_permissions SET permissions=jsonb_set(permissions,'{tickets.view_all}','false'::jsonb) WHERE organization_id=$1 AND role='manager'",[initialized.organization.id]);
    await migrationDb.query(ticketVisibilityMigration);
    const explicitFalseTemplate=await migrationDb.query("SELECT permissions->>'tickets.view_all' AS view_all FROM role_permissions WHERE organization_id=$1 AND role='manager'",[initialized.organization.id]);
    assert.equal(explicitFalseTemplate.rows[0].view_all,"false","ticket visibility migration preserves an explicit administrator denial when re-run");
    const preservedTemplate=await migrationDb.query(
      "SELECT permissions FROM role_permissions WHERE organization_id=$1 AND role='manager'",
      [initialized.organization.id]
    );
    const preservedMember=await migrationDb.query(
      "SELECT permissions FROM memberships WHERE organization_id=$1 AND user_id=$2",
      [initialized.organization.id,availabilityManager.id]
    );
    assert.deepEqual(preservedTemplate.rows[0].permissions,{...customManagerPermissions,"tickets.view_all":false},"migration preserves customized role permissions and an explicit denial");
    assert.deepEqual(preservedMember.rows[0].permissions,{...customManagerPermissions,"tickets.view_all":true},"migration preserves inherited manager team visibility and other customized permissions");
    await migrationDb.query("UPDATE role_permissions SET permissions=permissions-'procurement.view_all' WHERE organization_id=$1 AND role IN ('manager','employee')",[initialized.organization.id]);
    await migrationDb.query("UPDATE memberships SET permissions=permissions-'procurement.view_all' WHERE organization_id=$1 AND user_id=$2",[initialized.organization.id,availabilityManager.id]);
    const procurementVisibilityMigration=await fs.readFile(new URL("../migrations/025_procurement_view_all_permission.sql",import.meta.url),"utf8");
    await migrationDb.query(procurementVisibilityMigration);
    const migratedProcurementManager=await migrationDb.query("SELECT permissions->>'procurement.view_all' AS view_all FROM role_permissions WHERE organization_id=$1 AND role='manager'",[initialized.organization.id]);
    const migratedProcurementEmployee=await migrationDb.query("SELECT permissions->>'procurement.view_all' AS view_all FROM role_permissions WHERE organization_id=$1 AND role='employee'",[initialized.organization.id]);
    const migratedProcurementMember=await migrationDb.query("SELECT permissions->>'procurement.view_all' AS view_all FROM memberships WHERE organization_id=$1 AND user_id=$2",[initialized.organization.id,availabilityManager.id]);
    assert.equal(migratedProcurementManager.rows[0].view_all,"true","procurement visibility migration adds the legacy manager default");
    assert.equal(migratedProcurementEmployee.rows[0].view_all,"false","procurement visibility migration disables team access for employees");
    assert.equal(migratedProcurementMember.rows[0].view_all,"true","procurement visibility migration preserves legacy manager access");
    await migrationDb.query("UPDATE role_permissions SET permissions=jsonb_set(permissions,'{procurement.view_all}','false'::jsonb) WHERE organization_id=$1 AND role='manager'",[initialized.organization.id]);
    await migrationDb.query(procurementVisibilityMigration);
    const explicitFalseProcurement=await migrationDb.query("SELECT permissions->>'procurement.view_all' AS view_all FROM role_permissions WHERE organization_id=$1 AND role='manager'",[initialized.organization.id]);
    assert.equal(explicitFalseProcurement.rows[0].view_all,"false","procurement migration preserves explicit administrator denials when re-run");
    await migrationDb.query("UPDATE role_permissions SET permissions=permissions-'tickets.report_any' WHERE organization_id=$1 AND role IN ('manager','employee')",[initialized.organization.id]);
    await migrationDb.query("UPDATE memberships SET permissions=permissions-'tickets.report_any' WHERE organization_id=$1 AND user_id=$2",[initialized.organization.id,availabilityManager.id]);
    const reportAnyMigration=await fs.readFile(new URL("../migrations/026_ticket_report_any_permission.sql",import.meta.url),"utf8");
    await migrationDb.query(reportAnyMigration);
    const migratedManagerReport=await migrationDb.query("SELECT permissions->>'tickets.report_any' AS value FROM role_permissions WHERE organization_id=$1 AND role='manager'",[initialized.organization.id]);
    const migratedEmployeeReport=await migrationDb.query("SELECT permissions->>'tickets.report_any' AS value FROM role_permissions WHERE organization_id=$1 AND role='employee'",[initialized.organization.id]);
    const migratedMemberReport=await migrationDb.query("SELECT permissions->>'tickets.report_any' AS value FROM memberships WHERE organization_id=$1 AND user_id=$2",[initialized.organization.id,availabilityManager.id]);
    assert.equal(migratedManagerReport.rows[0].value,"true","report permission migration preserves previous manager capability");
    assert.equal(migratedEmployeeReport.rows[0].value,"false","report permission migration keeps employee access assigned-only by default");
    assert.equal(migratedMemberReport.rows[0].value,"true","report permission migration updates existing manager memberships");
    await migrationDb.query("UPDATE role_permissions SET permissions=jsonb_set(permissions,'{tickets.report_any}','false'::jsonb) WHERE organization_id=$1 AND role='manager'",[initialized.organization.id]);
    await migrationDb.query(reportAnyMigration);
    const explicitFalseReport=await migrationDb.query("SELECT permissions->>'tickets.report_any' AS value FROM role_permissions WHERE organization_id=$1 AND role='manager'",[initialized.organization.id]);
    assert.equal(explicitFalseReport.rows[0].value,"false","report permission migration preserves explicit administrator denials when re-run");
  }finally{await migrationDb.end();}

  const directCreationLogin=await call("/auth/login",{method:"POST",headers:{"X-Forwarded-For":"198.51.100.43"},body:{organizationSlug:slug,login:"admin",password:"ServiceFlow-New-Password-2026!"}});
  const directCreatedUser=await call("/users",{method:"POST",token:directCreationLogin.token,expected:201,body:{login:"ci-direct-worker",fullName:"CI Direct Worker",password:"x",role:"employee"}});
  const directUserAuditDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    const directUserEvent=await directUserAuditDb.query(
      "SELECT actor_id,entity_id,details FROM activity_log WHERE organization_id=$1 AND action='user.created' AND entity_id=$2",
      [initialized.organization.id,directCreatedUser.id]
    );
    assert.equal(directUserEvent.rowCount,1,"direct user creation is recorded in the activity history");
    assert.equal(directUserEvent.rows[0].actor_id,initialized.user.id,"the direct user creation history identifies its creator");
    assert.equal(directUserEvent.rows[0].details.login,"ci-direct-worker","the direct user creation history records the login");
    assert.equal(directUserEvent.rows[0].details.role,"employee","the direct user creation history records the assigned role");
  }finally{await directUserAuditDb.end();}

  const lifecycleToken=directCreationLogin.token;
  const legalHoldCustomer=await call("/customers",{method:"POST",token:lifecycleToken,expected:201,body:{name:"CI legal hold customer",legalName:"CI Legal Hold LLC"}});
  await call("/retention/customers/"+legalHoldCustomer.id+"/hold",{method:"PATCH",token:lifecycleToken,body:{hold:true,reason:"CI legal preservation test"}});
  const blockedLegalHoldPurge=await call("/retention/customers/"+legalHoldCustomer.id+"/purge",{
    method:"POST",token:lifecycleToken,expected:409,body:{
      confirmationName:legalHoldCustomer.name,reason:"CI forced purge must respect legal hold",force:true
    }
  });
  assert.equal(blockedLegalHoldPurge.reason,"legal_hold","forced purge cannot bypass a legal hold");
  assert.equal((await call("/customers",{token:lifecycleToken})).items.some(item=>item.id===legalHoldCustomer.id),true,"customer data remains intact while legal hold is active");
  const lifecycleDate=new Date();
  const lifecycleToday=lifecycleDate.toISOString().slice(0,10);
  lifecycleDate.setUTCFullYear(lifecycleDate.getUTCFullYear()+1);
  const lifecycleYearLater=lifecycleDate.toISOString().slice(0,10);
  const lifecycleCustomer=await call("/customers",{method:"POST",token:lifecycleToken,expected:201,body:{name:"CI lifecycle customer",legalName:"CI Lifecycle LLC"}});
  const lifecycleContract=await call("/contracts",{method:"POST",token:lifecycleToken,expected:201,body:{
    customerId:lifecycleCustomer.id,contractNumber:"CI-LIFECYCLE-001",startDate:"2026-01-01",endDate:"2099-12-31",objectIds:[]
  }});
  assert.ok(lifecycleContract.id,"contract is created for a customer");
  const lifecycleSecondContract=await call("/contracts",{method:"POST",token:lifecycleToken,expected:201,body:{
    customerId:lifecycleCustomer.id,contractNumber:"CI-LIFECYCLE-002",startDate:"2026-01-01",endDate:"2099-12-31",objectIds:[]
  }});
  assert.ok(lifecycleSecondContract.id,"a customer can have a second independent contract");
  assert.ok((await call("/contracts",{token:lifecycleToken})).items.some(item=>item.id===lifecycleContract.id),"contract appears in the contract list");
  const blockedForcePurge=await call("/retention/customers/"+lifecycleCustomer.id+"/purge",{
    method:"POST",token:lifecycleToken,expected:409,body:{
      confirmationName:lifecycleCustomer.name,reason:"CI active contract protection",force:true
    }
  });
  assert.equal(blockedForcePurge.reason,"active_contract","forced purge cannot bypass a current contract");
  assert.equal((await call("/customers",{token:lifecycleToken})).items.some(item=>item.id===lifecycleCustomer.id),true,"customer data remains intact while a contract is active");
  await call("/contracts/"+lifecycleContract.id+"/terminate",{method:"POST",token:lifecycleToken,body:{terminatedAt:lifecycleToday,reason:"CI retention test"}});
  const archiveBlockedBySecondContract=await call("/retention/customers/"+lifecycleCustomer.id+"/archive",{
    method:"POST",token:lifecycleToken,expected:409
  });
  assert.match(archiveBlockedBySecondContract.error,/действующим договором/i,"one expired contract does not archive a customer while another contract is active");
  await call("/contracts/"+lifecycleSecondContract.id+"/terminate",{method:"POST",token:lifecycleToken,body:{terminatedAt:lifecycleToday,reason:"CI second contract retention test"}});
  await call("/retention/customers/"+lifecycleCustomer.id+"/archive",{method:"POST",token:lifecycleToken});
  const lifecycleArchive=(await call("/retention/customers",{token:lifecycleToken})).items.find(item=>item.id===lifecycleCustomer.id);
  assert.equal(lifecycleArchive.status,"retention","terminated customer enters the retention period");
  assert.equal(String(lifecycleArchive.retention_until).slice(0,10),lifecycleYearLater,"customer data is retained for one year after contract termination");
  const lifecyclePreview=await call("/retention/customers/"+lifecycleCustomer.id+"/purge-preview",{token:lifecycleToken});
  assert.equal(lifecyclePreview.impact.contracts,2,"purge preview includes all contracts for the customer");
  const lifecyclePurge=await call("/retention/customers/"+lifecycleCustomer.id+"/purge",{method:"POST",token:lifecycleToken,body:{
    confirmationName:lifecycleCustomer.name,reason:"CI forced cleanup test",force:true
  }});
  assert.equal(lifecyclePurge.purged,true,"administrator can explicitly force a customer purge");
  assert.equal((await call("/customers",{token:lifecycleToken})).items.some(item=>item.id===lifecycleCustomer.id),false,"purged customer is removed from active data");
  const lifecycleExport=(await call("/retention/exports",{token:lifecycleToken})).items.find(item=>item.customer_id===lifecycleCustomer.id);
  assert.ok(lifecycleExport,"a checksummed customer export is retained before purge");
  assert.match(lifecycleExport.sha256,/^[0-9a-f]{64}$/,"customer export has a SHA256 checksum");
  const lifecycleAuditDb=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{
    const audit=await lifecycleAuditDb.query("SELECT action FROM data_purge_audit WHERE organization_id=$1 AND customer_id=$2 ORDER BY created_at",[initialized.organization.id,lifecycleCustomer.id]);
    assert.ok(audit.rows.some(row=>row.action==="exported"),"customer export is recorded in the purge audit");
    assert.ok(audit.rows.some(row=>row.action==="purged"),"permanent deletion is recorded in the purge audit");
  }finally{await lifecycleAuditDb.end();}

  console.log("ServiceFlow API smoke tests passed: setup, login, authorization, module switches, tenant isolation, objects, document upload/list/download/type validation/delete, tickets, scheduling, procurement, login rate limiting.");
}catch(error){
  console.error(error);
  process.exitCode=1;
}finally{
  if(child.exitCode===null)child.kill("SIGTERM");
  const stopped=child.exitCode!==null||await new Promise(resolve=>{
    const timeout=setTimeout(()=>resolve(false),5000);
    child.once("exit",()=>{clearTimeout(timeout);resolve(true);});
  });
  if(!stopped){
    child.kill("SIGKILL");
    await fs.rm(uploadRoot,{recursive:true,force:true});
    throw new Error("API did not finish graceful shutdown within five seconds after SIGTERM");
  }
  assert.equal(child.exitCode,0,`API did not exit cleanly after SIGTERM: ${childOutput}`);
  assert.match(childOutput,/stopping new requests and draining active work/, "API must stop accepting requests and drain active work before exiting");
  assert.match(childOutput,/ServiceFlow API shutdown complete/, "API must confirm graceful shutdown completed");
  await fs.rm(uploadRoot,{recursive:true,force:true});
}
