import { spawn } from "node:child_process";
import assert from "node:assert/strict";

const port=Number(process.env.SMOKE_PORT||3199);
const base=`http://127.0.0.1:${port}/api`;
const setupToken=process.env.SETUP_TOKEN;
if(!setupToken||setupToken.length<24)throw new Error("SETUP_TOKEN is required for smoke tests");
const child=spawn(process.execPath,["src/index.js"],{
  cwd:process.cwd(),
  env:{...process.env,PORT:String(port),JWT_SECRET:process.env.JWT_SECRET||"serviceflow-smoke-jwt-secret-at-least-32-characters"},
  stdio:["ignore","pipe","pipe"]
});
let childOutput="";
child.stdout.on("data",chunk=>childOutput+=chunk);
child.stderr.on("data",chunk=>childOutput+=chunk);

async function call(path,{method="GET",token,body,expected=200}={}){
  const response=await fetch(base+path,{
    method,
    headers:{
      ...(token?{Authorization:`Bearer ${token}`}:{}),
      ...(body?{"Content-Type":"application/json"}:{})
    },
    body:body?JSON.stringify(body):undefined
  });
  const raw=await response.text();
  let data={};
  try{data=raw?JSON.parse(raw):{};}catch{}
  assert.equal(response.status,expected,`${method} ${path}: expected ${expected}, got ${response.status}: ${raw}`);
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

  const slug="serviceflow-ci";
  const email="ci-admin@example.invalid";
  const password="ServiceFlow-CI-Password-2026!";
  const initialized=await call("/setup/initialize",{method:"POST",expected:201,body:{
    setupToken,organizationName:"ServiceFlow CI",organizationSlug:slug,
    fullName:"CI Administrator",email,password
  }});
  assert.ok(initialized.token);
  assert.equal(initialized.user.email,email);

  await call("/setup/initialize",{method:"POST",expected:409,body:{
    setupToken,organizationName:"Second Setup",organizationSlug:"second-ci",
    fullName:"Second Admin",email:"second@example.invalid",password
  }});

  const login=await call("/auth/login",{method:"POST",body:{organizationSlug:slug,email,password}});
  assert.ok(login.token);
  const me=await call("/auth/me",{token:login.token});
  assert.equal(me.role,"admin");
  assert.equal(me.email,email);

  const settings=await call("/settings",{token:login.token});
  assert.equal(settings.modules.reports,false);
  await call("/settings/modules",{method:"PATCH",token:login.token,expected:400,body:{modules:{maintenance:true}}});
  await call("/reports/summary",{token:login.token,expected:404});
  await call("/settings/modules",{method:"PATCH",token:login.token,body:{modules:{reports:true,procurement:false}}});
  await call("/reports/summary",{token:login.token});
  await call("/procurement",{token:login.token,expected:404});
  await call("/settings/modules",{method:"PATCH",token:login.token,body:{modules:{reports:false,procurement:true}}});

  const object=await call("/objects",{method:"POST",token:login.token,expected:201,body:{
    name:"CI test object",address:"Test street 1",notes:"Smoke test"
  }});
  assert.ok(object.id);

  const ticket=await call("/tickets",{method:"POST",token:login.token,expected:201,body:{
    title:"CI test ticket",description:"Verify ticket creation",objectId:object.id,priority:"normal"
  }});
  assert.ok(ticket.id);
  const plannedAt=new Date(Date.now()+60*60*1000).toISOString();
  const deadlineAt=new Date(Date.now()+3*60*60*1000).toISOString();
  const scheduled=await call(`/tickets/${ticket.id}/schedule`,{method:"PATCH",token:login.token,body:{plannedAt,deadlineAt}});
  assert.ok(scheduled.planned_at);
  assert.ok(scheduled.deadline_at);
  await call(`/tickets/${ticket.id}/schedule`,{method:"PATCH",token:login.token,expected:400,body:{plannedAt:deadlineAt,deadlineAt:plannedAt}});
  const tickets=await call("/tickets",{token:login.token});
  assert.ok(tickets.items.some(item=>item.id===ticket.id));
  await call("/auth/me",{expected:401});

  console.log("ServiceFlow API smoke tests passed: setup, login, permissions, module switches, objects, tickets, scheduling.");
}catch(error){
  console.error(error);
  process.exitCode=1;
}finally{
  child.kill("SIGTERM");
  await new Promise(resolve=>{
    if(child.exitCode!==null)return resolve();
    child.once("exit",resolve);
    setTimeout(resolve,3000);
  });
}
