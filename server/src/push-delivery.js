import webpush from "web-push";
import { pool } from "./db.js";

const VISIBILITY_SQL = `
  AND (
    n.entity_type NOT IN ('object','ticket','maintenance_plan','procurement')
    OR n.entity_id IS NULL
    OR (n.entity_type='object' AND (m.role='admin' OR serviceflow_can_access_object(n.organization_id,s.user_id,n.entity_id)))
    OR (n.entity_type='ticket' AND EXISTS(
      SELECT 1 FROM tickets t
      WHERE t.id=n.entity_id AND t.organization_id=n.organization_id
        AND (
          (m.role='admin' OR (
            COALESCE((m.permissions->>'tickets.view')::boolean,false)
            AND COALESCE((m.permissions->>'tickets.view_all')::boolean,false)
          ))
          OR t.assignee_id=s.user_id OR t.created_by=s.user_id
          OR (t.status='new' AND t.assignee_id IS NULL AND (
            t.department_folder_id IS NULL
            OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=t.organization_id AND fm.folder_id=t.department_folder_id AND fm.user_id=s.user_id)
            OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=t.organization_id AND f.id=t.department_folder_id AND f.manager_id=s.user_id)
          ))
          OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=t.organization_id AND fm.folder_id=t.department_folder_id AND fm.user_id=s.user_id)
          OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=t.organization_id AND f.id=t.department_folder_id AND f.manager_id=s.user_id)
        )
        AND (m.role='admin' OR t.object_id IS NULL OR serviceflow_can_access_object(n.organization_id,s.user_id,t.object_id))
    ))
    OR (n.entity_type='maintenance_plan' AND EXISTS(
      SELECT 1 FROM maintenance_plans mp
      WHERE mp.id=n.entity_id AND mp.organization_id=n.organization_id
        AND ((m.role='admin' OR COALESCE((m.permissions->>'maintenance.manage')::boolean,false))
          OR mp.assigned_to IS NULL OR mp.assigned_to=s.user_id)
        AND (m.role='admin' OR serviceflow_can_access_object(n.organization_id,s.user_id,mp.object_id))
    ))
    OR (n.entity_type='procurement' AND EXISTS(
      SELECT 1 FROM procurement_requests pr
      WHERE pr.id=n.entity_id AND pr.organization_id=n.organization_id
        AND ((m.role='admin' OR (
          COALESCE((m.permissions->>'procurement.view')::boolean,false)
          AND COALESCE((m.permissions->>'procurement.view_all')::boolean,false)
        )) OR pr.requested_by=s.user_id)
        AND (
          COALESCE(pr.object_id,(SELECT t.object_id FROM tickets t WHERE t.id=pr.ticket_id AND t.organization_id=pr.organization_id)) IS NULL
          OR m.role='admin'
          OR serviceflow_can_access_object(n.organization_id,s.user_id,COALESCE(pr.object_id,(SELECT t.object_id FROM tickets t WHERE t.id=pr.ticket_id AND t.organization_id=pr.organization_id)))
        )
    ))
  )
`;

const safePayload = JSON.stringify({
  title: "ServiceFlow",
  body: "У вас новое уведомление. Откройте приложение, чтобы посмотреть подробности.",
  url: "/",
  tag: "serviceflow-notification"
});
const retryDelaySeconds = attempts => [60,300,900,3600,21600,43200,86400][Math.min(attempts-1,6)];

export function createPushDeliveryWorker({database=pool,sender=webpush,env=process.env,logger=console,intervalMs=15000}={}) {
  let timer=null,activeRun=null,vapidReady=false;
  function configureSender(){
    if(vapidReady)return true;
    const {VAPID_PUBLIC_KEY,VAPID_PRIVATE_KEY,VAPID_SUBJECT}=env;
    if(!VAPID_PUBLIC_KEY||!VAPID_PRIVATE_KEY||!VAPID_SUBJECT)return false;
    sender.setVapidDetails(VAPID_SUBJECT,VAPID_PUBLIC_KEY,VAPID_PRIVATE_KEY);
    vapidReady=true;
    return true;
  }
  async function claimBatch(){
    const client=await database.connect();
    try{
      await client.query("BEGIN");
      const result=await client.query(`
        WITH selected AS (
          SELECT notification_id FROM push_delivery_queue
          WHERE completed_at IS NULL AND created_at>now()-interval '24 hours'
            AND next_attempt_at<=now()
            AND (locked_at IS NULL OR locked_at<now()-interval '2 minutes')
          ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 20
        )
        UPDATE push_delivery_queue q SET locked_at=now()
        FROM selected s WHERE q.notification_id=s.notification_id
        RETURNING q.notification_id
      `);
      await client.query("UPDATE push_delivery_queue SET completed_at=now(),last_error='Notification expired before delivery' WHERE completed_at IS NULL AND created_at<=now()-interval '24 hours'");
      await client.query("COMMIT");
      return result.rows.map(row=>row.notification_id);
    }catch(error){
      await client.query("ROLLBACK").catch(()=>{});
      throw error;
    }finally{client.release();}
  }
  async function processNotification(notificationId){
    const eligible=await database.query(`
      SELECT s.id AS subscription_id,s.endpoint,s.p256dh,s.auth
      FROM notifications n
      JOIN push_subscriptions s ON s.organization_id=n.organization_id AND s.disabled_at IS NULL
      JOIN users u ON u.id=s.user_id AND u.is_active=true
      JOIN memberships m ON m.organization_id=s.organization_id AND m.user_id=s.user_id AND m.is_active=true
      LEFT JOIN notification_preferences np ON np.organization_id=s.organization_id AND np.user_id=s.user_id
      WHERE n.id=$1 AND (n.user_id=s.user_id OR n.user_id IS NULL)
        AND COALESCE((np.preferences->>n.category)::boolean,true)=true
        ${VISIBILITY_SQL}
    `,[notificationId]);
    const eligibleIds=eligible.rows.map(row=>row.subscription_id);
    await database.query(
      `UPDATE push_notification_deliveries SET status='cancelled',last_error='Recipient access or preference no longer allows delivery'
       WHERE notification_id=$1 AND status='pending' AND NOT (subscription_id=ANY($2::uuid[]))`,
      [notificationId,eligibleIds]
    );
    for(const row of eligible.rows){
      await database.query(
        "INSERT INTO push_notification_deliveries(notification_id,subscription_id) VALUES($1,$2) ON CONFLICT(notification_id,subscription_id) DO NOTHING",
        [notificationId,row.subscription_id]
      );
    }
    const pending=await database.query(
      `SELECT d.id,d.attempts,s.id AS subscription_id,s.endpoint,s.p256dh,s.auth
       FROM push_notification_deliveries d
       JOIN push_subscriptions s ON s.id=d.subscription_id AND s.disabled_at IS NULL
       WHERE d.notification_id=$1 AND d.status='pending' AND d.next_attempt_at<=now()
         AND s.id=ANY($2::uuid[])
       ORDER BY d.created_at LIMIT 100`,
      [notificationId,eligibleIds]
    );
    for(const delivery of pending.rows){
      try{
        await sender.sendNotification(
          {endpoint:delivery.endpoint,keys:{p256dh:delivery.p256dh,auth:delivery.auth}},
          safePayload,{TTL:120,urgency:"normal"}
        );
        await database.query("UPDATE push_notification_deliveries SET status='sent',attempts=attempts+1,sent_at=now(),last_error=NULL WHERE id=$1",[delivery.id]);
        await database.query("UPDATE push_subscriptions SET last_used_at=now() WHERE id=$1",[delivery.subscription_id]);
      }catch(error){
        const statusCode=Number(error.statusCode||error.status||0),attempts=Number(delivery.attempts||0)+1;
        const failureReason=statusCode?`Push service returned HTTP ${statusCode}`:"Push service request failed";
        const permanent=statusCode===404||statusCode===410||(statusCode>=400&&statusCode<500&&statusCode!==429);
        if(statusCode===404||statusCode===410)await database.query("UPDATE push_subscriptions SET disabled_at=now() WHERE id=$1",[delivery.subscription_id]);
        if(permanent||attempts>=8){
          await database.query("UPDATE push_notification_deliveries SET status='failed',attempts=$2,last_error=$3 WHERE id=$1",[delivery.id,attempts,failureReason]);
        }else{
          await database.query("UPDATE push_notification_deliveries SET attempts=$2,next_attempt_at=now()+make_interval(secs=>$3),last_error=$4 WHERE id=$1",[delivery.id,attempts,retryDelaySeconds(attempts),String(error.message||"Push delivery failed").slice(0,500)]);
        }
      }
    }
    const remaining=await database.query("SELECT count(*)::int AS count,min(next_attempt_at) AS next_attempt_at FROM push_notification_deliveries WHERE notification_id=$1 AND status='pending'",[notificationId]);
    if(remaining.rows[0].count===0){
      await database.query("UPDATE push_delivery_queue SET completed_at=now(),locked_at=NULL,last_error=NULL WHERE notification_id=$1",[notificationId]);
    }else{
      await database.query("UPDATE push_delivery_queue SET locked_at=NULL,next_attempt_at=GREATEST($2::timestamptz,now()+interval '30 seconds'),last_error='Some push deliveries will be retried' WHERE notification_id=$1",[notificationId,remaining.rows[0].next_attempt_at]);
    }
  }
  async function runOnce(){
    if(activeRun)return activeRun;
    activeRun=(async()=>{
      const configured=configureSender(),ids=await claimBatch();
      for(const id of ids){
        if(!configured){
          await database.query("UPDATE push_delivery_queue SET completed_at=now(),locked_at=NULL,last_error='Push delivery is not configured' WHERE notification_id=$1",[id]);
          continue;
        }
        try{await processNotification(id);}
        catch(error){
          logger.error("[push] notification delivery failed",error.message);
          await database.query("UPDATE push_delivery_queue SET locked_at=NULL,next_attempt_at=now()+interval '1 minute',last_error=$2 WHERE notification_id=$1",[id,String(error.message||"Push delivery failed").slice(0,500)]).catch(()=>{});
        }
      }
      return ids.length;
    })().finally(()=>{activeRun=null;});
    return activeRun;
  }
  function start(){
    if(timer)return;
    timer=setInterval(()=>{void runOnce().catch(error=>logger.error("[push] worker cycle failed",error.message));},intervalMs);
    timer.unref?.();
    void runOnce().catch(error=>logger.error("[push] initial worker cycle failed",error.message));
  }
  async function stop(){
    if(timer)clearInterval(timer);
    timer=null;
    if(activeRun)await activeRun.catch(()=>{});
  }
  return {start,stop,runOnce,processNotification};
}
const worker=createPushDeliveryWorker();
export const startPushDeliveryWorker=()=>worker.start();
export const stopPushDeliveryWorker=()=>worker.stop();
