import test from "node:test";
import assert from "node:assert/strict";
import { createPushDeliveryWorker } from "../src/push-delivery.js";

test("push worker drains queued events without sending when VAPID is not configured",async()=>{
  const calls=[];
  const database={
    async connect(){return {async query(sql){calls.push(sql);if(sql.includes("RETURNING q.notification_id"))return {rows:[{notification_id:"notification-1"}]};return {rows:[]};},release(){}}},
    async query(sql,params){calls.push({sql,params});return {rows:[]};}
  };
  const sender={setVapidDetails(){throw new Error("must not configure sender");},async sendNotification(){throw new Error("must not send");}};
  const worker=createPushDeliveryWorker({database,sender,env:{},logger:{error(){}}});
  assert.equal(await worker.runOnce(),1);
  assert.ok(calls.some(call=>typeof call==="object"&&call.sql.includes("Push delivery is not configured")));
  await worker.stop();
});

test("push worker sends a generic payload only to subscriptions allowed by its visibility query",async()=>{
  const calls=[];
  const database={
    async connect(){return {async query(sql){if(sql.includes("RETURNING q.notification_id"))return {rows:[{notification_id:"notification-2"}]};return {rows:[]};},release(){}}},
    async query(sql,params){
      calls.push({sql,params});
      if(sql.includes("FROM notifications n"))return {rows:[{subscription_id:"subscription-1",endpoint:"https://fcm.googleapis.com/fcm/send/test",p256dh:"p".repeat(50),auth:"a".repeat(20)}]};
      if(sql.includes("SELECT d.id,d.attempts"))return {rows:[{id:"delivery-1",attempts:0,subscription_id:"subscription-1",endpoint:"https://fcm.googleapis.com/fcm/send/test",p256dh:"p".repeat(50),auth:"a".repeat(20)}]};
      if(sql.includes("SELECT count(*)::int"))return {rows:[{count:0,next_attempt_at:null}]};
      return {rows:[]};
    }
  };
  let configured=0,sent=0;
  const sender={setVapidDetails(subject,pub,priv){assert.equal(subject,"mailto:ops@example.com");assert.equal(pub,"public");assert.equal(priv,"private");configured++;},async sendNotification(subscription,payload,options){assert.equal(subscription.endpoint,"https://fcm.googleapis.com/fcm/send/test");assert.match(payload,/У вас новое уведомление/);assert.equal(options.TTL,120);sent++;}};
  const worker=createPushDeliveryWorker({database,sender,env:{VAPID_SUBJECT:"mailto:ops@example.com",VAPID_PUBLIC_KEY:"public",VAPID_PRIVATE_KEY:"private"},logger:{error(){}}});
  assert.equal(await worker.runOnce(),1);
  assert.equal(configured,1);
  assert.equal(sent,1);
  assert.ok(calls.some(call=>call.sql.includes("SET status='sent'")));
  const visibilityQuery=calls.find(call=>call.sql.includes("FROM notifications n")).sql;
  assert.ok(visibilityQuery.includes("serviceflow_can_access_object"));
  assert.ok(visibilityQuery.includes("np.preferences->>n.category"),"delivery honors each employee notification category preferences");
  await worker.stop();
});

test("push worker revokes expired endpoints and permanently failed deliveries",async()=>{
  const updates=[];
  const database={
    async connect(){return {async query(sql){if(sql.includes("RETURNING q.notification_id"))return {rows:[{notification_id:"notification-3"}]};return {rows:[]};},release(){}}},
    async query(sql,params){
      if(sql.includes("FROM notifications n"))return {rows:[{subscription_id:"subscription-3",endpoint:"https://web.push.apple.com/test",p256dh:"p".repeat(50),auth:"a".repeat(20)}]};
      if(sql.includes("SELECT d.id,d.attempts"))return {rows:[{id:"delivery-3",attempts:0,subscription_id:"subscription-3",endpoint:"https://web.push.apple.com/test",p256dh:"p".repeat(50),auth:"a".repeat(20)}]};
      if(sql.includes("SELECT count(*)::int"))return {rows:[{count:0,next_attempt_at:null}]};
      updates.push({sql,params});return {rows:[]};
    }
  };
  const sender={setVapidDetails(){},async sendNotification(){const error=new Error("Gone");error.statusCode=410;throw error;}};
  const worker=createPushDeliveryWorker({database,sender,env:{VAPID_SUBJECT:"mailto:ops@example.com",VAPID_PUBLIC_KEY:"public",VAPID_PRIVATE_KEY:"private"},logger:{error(){}}});
  await worker.runOnce();
  assert.ok(updates.some(call=>call.sql.includes("SET disabled_at=now()")));
  assert.ok(updates.some(call=>call.sql.includes("status='failed'")));
  await worker.stop();
});
