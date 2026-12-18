import { pool } from "./db.js";

const SWEEP_SQL = `
  WITH due AS (
    SELECT t.id,t.organization_id,t.number,t.planned_at
    FROM tickets t
    WHERE t.planned_at < now()
      AND t.status NOT IN ('completed','cancelled')
      AND NOT EXISTS (
        SELECT 1 FROM ticket_planned_visit_alerts a
        WHERE a.ticket_id=t.id AND a.planned_at=t.planned_at
      )
      -- Do not claim the reminder until at least one eligible recipient exists.
      -- Otherwise a reminder could be permanently consumed while nobody can receive it.
      AND EXISTS (
        SELECT 1 FROM memberships m
        WHERE m.organization_id=t.organization_id AND m.is_active=true
          AND (
            m.role='admin'
            OR (
              COALESCE(m.permissions->'tickets.view' = 'true'::jsonb,false)
              AND COALESCE(m.permissions->'tickets.view_all' = 'true'::jsonb,false)
            )
          )
      )
    ORDER BY t.planned_at,t.id
    FOR UPDATE OF t SKIP LOCKED
    LIMIT 100
  ),
  claimed AS (
    INSERT INTO ticket_planned_visit_alerts(ticket_id,planned_at)
    SELECT id,planned_at FROM due
    ON CONFLICT(ticket_id,planned_at) DO NOTHING
    RETURNING ticket_id,planned_at
  )
  INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id,category)
  SELECT t.organization_id,m.user_id,
    'Плановый выезд пропущен',
    'Согласованное время выезда по заявке №' || t.number::text || ' прошло. Проверьте результат или согласуйте новую дату.',
    'ticket',t.id,'ticket_status'
  FROM claimed a
  JOIN tickets t ON t.id=a.ticket_id AND t.planned_at=a.planned_at
    AND t.status NOT IN ('completed','cancelled')
  JOIN memberships m ON m.organization_id=t.organization_id AND m.is_active=true
    AND (
      m.role='admin'
      OR (
        COALESCE(m.permissions->'tickets.view' = 'true'::jsonb,false)
        AND COALESCE(m.permissions->'tickets.view_all' = 'true'::jsonb,false)
      )
    )
  RETURNING id
`;

export function createTicketScheduleReminderWorker({
  database=pool,logger=console,intervalMs=60_000
}={}) {
  let timer=null,activeRun=null;
  async function runOnce() {
    if(activeRun)return activeRun;
    activeRun=(async()=>{
      const result=await database.query(SWEEP_SQL);
      if(result.rowCount)logger.info?.("ServiceFlow planned-visit reminders:",result.rowCount);
      return result.rowCount||0;
    })().finally(()=>{activeRun=null;});
    return activeRun;
  }
  function start() {
    if(timer)return;
    timer=setInterval(()=>void runOnce().catch(error=>logger.error("ServiceFlow planned-visit reminder sweep failed:",error.message)),intervalMs);
    timer.unref?.();
    void runOnce().catch(error=>logger.error("ServiceFlow initial planned-visit reminder sweep failed:",error.message));
  }
  async function stop() {
    if(timer)clearInterval(timer);
    timer=null;
    if(activeRun)await activeRun.catch(()=>{});
  }
  return {start,stop,runOnce};
}

const worker=createTicketScheduleReminderWorker();
export const startTicketScheduleReminderWorker=()=>worker.start();
export const stopTicketScheduleReminderWorker=()=>worker.stop();
