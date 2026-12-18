import test from "node:test";
import assert from "node:assert/strict";
import { createTicketScheduleReminderWorker } from "../src/ticket-schedule-reminders.js";

test("planned visit reminder sweep is idempotent and reports inserted notifications",async()=>{
  const calls=[];
  const worker=createTicketScheduleReminderWorker({
    database:{query:async(sql)=>{calls.push(sql);return {rowCount:2};}},
    logger:{info(){},error(){}}
  });
  assert.equal(await worker.runOnce(),2);
  assert.equal(calls.length,1);
  assert.match(calls[0],/ticket_planned_visit_alerts/);
  assert.match(calls[0],/ON CONFLICT\(ticket_id,planned_at\) DO NOTHING/);
  assert.match(calls[0],/t\.planned_at < now\(\)/);
  assert.match(calls[0],/t\.status NOT IN \('completed','cancelled'\)/);
  assert.match(calls[0],/tickets\.view_all/);
  assert.match(calls[0],/Do not claim the reminder until at least one eligible recipient exists/);
  assert.match(calls[0],/COALESCE\(m\.permissions->'tickets\.view' = 'true'::jsonb,false\)/);
  assert.match(calls[0],/COALESCE\(m\.permissions->'tickets\.view_all' = 'true'::jsonb,false\)/);
  assert.ok(calls[0].indexOf("AND EXISTS (") < calls[0].indexOf("claimed AS"),"recipient eligibility is checked before the reminder is claimed");
});

test("concurrent sweep calls share one active database query",async()=>{
  let resolveQuery;
  let callCount=0;
  const worker=createTicketScheduleReminderWorker({
    database:{query:()=>{callCount++;return new Promise(resolve=>{resolveQuery=resolve;});}},
    logger:{info(){},error(){}}
  });
  const first=worker.runOnce();
  const second=worker.runOnce();
  assert.equal(callCount,1);
  resolveQuery({rowCount:1});
  assert.equal(await first,1);
  assert.equal(await second,1);
});
