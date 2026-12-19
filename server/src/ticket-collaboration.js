import { Router } from "express";
import { z } from "zod";
import { pool, query } from "./db.js";
import { requireAuth, requirePermission } from "./auth.js";
import { formatLocalDateInput, isValidDateInput } from "./date-utils.js";
import { createTicketWorkspaceMiddleware } from "./ticket-workspace-middleware.js";

const router = Router();
const requireTicketWorkspace = createTicketWorkspaceMiddleware({ query });

async function canReadCollaborativeTicket(db, req, ticketId) {
  const result = await db.query(
    `SELECT t.id,t.status,t.assignee_id,t.created_by,t.object_id,t.planned_at,t.department_folder_id,
       (
         $3::boolean OR t.assignee_id=$2 OR t.created_by=$2
         OR EXISTS (SELECT 1 FROM ticket_assignees ta
                    WHERE ta.organization_id=t.organization_id AND ta.ticket_id=t.id
                      AND ta.user_id=$2 AND ta.assignment_status IN ('pending','accepted'))
         OR EXISTS (SELECT 1 FROM organization_folder_members fm
                    WHERE fm.organization_id=t.organization_id AND fm.folder_id=t.department_folder_id AND fm.user_id=$2)
         OR EXISTS (SELECT 1 FROM organization_folders folder
                    WHERE folder.organization_id=t.organization_id AND folder.id=t.department_folder_id AND folder.manager_id=$2)
         OR (t.status='new' AND t.assignee_id IS NULL AND
             (t.department_folder_id IS NULL OR EXISTS (
               SELECT 1 FROM organization_folder_members fm
               WHERE fm.organization_id=t.organization_id AND fm.folder_id=t.department_folder_id AND fm.user_id=$2
             )))
       ) AS can_read,
       ($4='admin' OR t.object_id IS NULL OR serviceflow_can_access_object($1,$2,t.object_id)) AS object_allowed
     FROM tickets t
     WHERE t.id=$5 AND t.organization_id=$1 AND t.workspace=$6`,
    [req.user.organization_id, req.user.id,
      req.user.role === "admin" || (req.user.permissions?.["tickets.view"] === true && req.user.permissions?.["tickets.view_all"] === true),
      req.user.role, ticketId, req.ticketWorkspace]
  );
  if (!result.rowCount || !result.rows[0].can_read || !result.rows[0].object_allowed) return null;
  return result.rows[0];
}

async function notifyAbsenceScheduleConflicts(client,{organizationId,userId,startsOn,endsOn,absenceId}){
  const result=await client.query(
    `SELECT count(DISTINCT t.id)::int AS count,
       COALESCE(string_agg(DISTINCT '#'||t.number::text,', ' ORDER BY '#'||t.number::text),'') AS ticket_numbers,
       COALESCE((SELECT full_name FROM users WHERE id=$2),'Сотрудник') AS employee_name
     FROM tickets t
     WHERE t.organization_id=$1
       AND t.status NOT IN ('completed','cancelled')
       AND t.planned_at IS NOT NULL
       AND t.planned_at::date BETWEEN $3::date AND $4::date
       AND (
         t.assignee_id=$2
         OR EXISTS (
           SELECT 1 FROM ticket_assignees ta
           WHERE ta.organization_id=t.organization_id AND ta.ticket_id=t.id
             AND ta.user_id=$2 AND ta.assignment_status='accepted'
         )
       )`,
    [organizationId,userId,startsOn,endsOn]
  );
  const conflict=result.rows[0];
  if(conflict.count>0){
    const body=`У сотрудника ${conflict.employee_name} есть ${conflict.count} заявок с плановым выездом в период отсутствия (${startsOn} — ${endsOn}): ${conflict.ticket_numbers}. Проверьте и при необходимости переназначьте.`;
    await client.query(
      `INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id,category)
       SELECT $1,recipients.user_id,'Плановые выезды пересекаются с отсутствием',$2,'staff_absence',$3,'team'
       FROM (
         SELECT m.user_id FROM memberships m
         WHERE m.organization_id=$1 AND m.is_active=true
           AND (m.role='admin' OR m.permissions @> '{"team.availability.manage":true}'::jsonb)
         UNION SELECT $4::uuid
       ) recipients`,
      [organizationId,body,absenceId,userId]
    );
  }
  return conflict.count;
}

router.post("/team/availability", requireAuth, async (req, res) => {
  const parsed = z.object({
    targetUserId: z.string().uuid().optional(),
    status: z.enum(["available", "busy", "unavailable"]),
    reason: z.string().trim().max(300).optional().default(""),
    objectId: z.string().uuid().nullable().optional(),
    availableUntil: z.string().datetime().nullable().optional()
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Проверьте статус, причину и время освобождения" });
  const targetUserId = parsed.data.targetUserId || req.user.id;
  const managesOthers = req.user.role === "admin" || req.user.permissions?.["team.availability.manage"] === true;
  if (targetUserId !== req.user.id && !managesOthers) return res.status(403).json({ error: "Изменять занятость других сотрудников может только руководитель с соответствующим правом" });
  if (parsed.data.status === "busy" && !parsed.data.reason) return res.status(400).json({ error: "Укажите, какой работой занят сотрудник" });
  const member = await query(
    "SELECT 1 FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.organization_id=$1 AND m.user_id=$2 AND m.is_active=true AND u.is_active=true",
    [req.user.organization_id, targetUserId]
  );
  if (!member.rowCount) return res.status(404).json({ error: "Сотрудник не найден или заблокирован" });
  const objectId = parsed.data.status === "busy" ? (parsed.data.objectId || null) : null;
  if (objectId) {
    const object = await query(
      "SELECT 1 FROM objects o WHERE o.id=$1 AND o.organization_id=$2 AND o.is_archived=false AND ($3='admin' OR serviceflow_can_access_object($2,$4,o.id)) AND serviceflow_can_access_object($2,$5,o.id)",
      [objectId, req.user.organization_id, req.user.role, req.user.id, targetUserId]
    );
    if (!object.rowCount) return res.status(400).json({ error: "Выбранный объект недоступен" });
  }
  const status = parsed.data.availableUntil && new Date(parsed.data.availableUntil) <= new Date() ? "available" : parsed.data.status;
  const result = await query(
    `INSERT INTO staff_availability(organization_id,user_id,status,reason,object_id,available_until,updated_by)
     VALUES($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT(organization_id,user_id) DO UPDATE SET
       status=EXCLUDED.status,reason=EXCLUDED.reason,object_id=EXCLUDED.object_id,
       available_until=EXCLUDED.available_until,updated_by=EXCLUDED.updated_by,updated_at=now()
     RETURNING user_id,status,reason,object_id,available_until,updated_at`,
    [req.user.organization_id, targetUserId, status, status === "available" ? "" : parsed.data.reason, objectId, parsed.data.availableUntil || null, req.user.id]
  );
  res.json(result.rows[0]);
});

router.get("/team/workload", requireAuth, async (req, res) => {
  const parsed = z.object({
    from: z.string().refine(isValidDateInput).optional(),
    to: z.string().refine(isValidDateInput).optional()
  }).safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "Некорректный период статистики" });
  const today = new Date();
  const from = parsed.data.from || formatLocalDateInput(new Date(today.getFullYear(), today.getMonth(), 1));
  const to = parsed.data.to || formatLocalDateInput(today);
  if (from > to) return res.status(400).json({ error: "Начало периода не может быть позже окончания" });

  const canViewTeam = req.user.role === "admin" || req.user.permissions?.["users.view"] === true || req.user.permissions?.["team.availability.manage"] === true;
  const canViewTeamWorkload = req.user.role === "admin" || (req.user.permissions?.["users.view"] === true && req.user.permissions?.["tickets.view"] === true && req.user.permissions?.["tickets.view_all"] === true);
  const canViewOwnWorkload = req.user.role === "admin" || req.user.permissions?.["tickets.view"] === true;
  const result = await query(
    `SELECT u.id,u.full_name,m.role,
       CASE WHEN $7::boolean OR u.id=$5 THEN count(t.id) FILTER (WHERE t.status IN ('accepted','in_progress','waiting_equipment'))::int ELSE 0 END AS active,
       CASE WHEN $7::boolean OR u.id=$5 THEN count(t.id) FILTER (WHERE t.status IN ('accepted','in_progress','waiting_equipment') AND t.deadline_at < now())::int ELSE 0 END AS overdue,
       CASE WHEN $7::boolean OR u.id=$5 THEN count(t.id) FILTER (WHERE t.status='completed' AND t.updated_at >= $2::date AND t.updated_at < $3::date + interval '1 day')::int ELSE 0 END AS completed_in_period,
       CASE WHEN absence.id IS NOT NULL THEN 'unavailable'
         WHEN sa.available_until IS NOT NULL AND sa.available_until <= now() THEN 'available'
         ELSE COALESCE(sa.status,'available') END AS availability_status,
       CASE WHEN absence.id IS NOT NULL THEN
           CASE absence.absence_type WHEN 'vacation' THEN 'Отпуск' WHEN 'sick_leave' THEN 'Больничный' ELSE 'Отгул' END
         WHEN sa.available_until IS NOT NULL AND sa.available_until <= now() THEN ''
         ELSE COALESCE(sa.reason,'') END AS availability_reason,
       absence.absence_type AS active_absence_type,
       absence.starts_on AS absence_starts_on,
       absence.ends_on AS absence_ends_on,
       next_absence.absence_type AS next_absence_type,
       next_absence.starts_on AS next_absence_starts_on,
       next_absence.ends_on AS next_absence_ends_on,
       CASE WHEN o.id IS NOT NULL AND ($4='admin' OR serviceflow_can_access_object($1,$5,o.id)) THEN sa.object_id ELSE NULL END AS availability_object_id,
       CASE WHEN sa.available_until IS NOT NULL AND sa.available_until <= now() THEN NULL ELSE sa.available_until END AS availability_until,
       CASE WHEN o.id IS NOT NULL AND ($4='admin' OR serviceflow_can_access_object($1,$5,o.id)) THEN o.name ELSE NULL END AS availability_object_name,
       updater.full_name AS availability_updated_by
     FROM memberships m
     JOIN users u ON u.id=m.user_id AND u.is_active=true
     LEFT JOIN tickets t ON t.organization_id=m.organization_id AND (t.assignee_id=u.id OR EXISTS (SELECT 1 FROM ticket_assignees ta WHERE ta.organization_id=t.organization_id AND ta.ticket_id=t.id AND ta.user_id=u.id AND ta.assignment_status='accepted'))
       AND ($4='admin' OR t.object_id IS NULL OR serviceflow_can_access_object($1,$5,t.object_id))
       AND ($7::boolean OR ($8::boolean AND u.id=$5))
     LEFT JOIN staff_availability sa ON sa.organization_id=m.organization_id AND sa.user_id=u.id
     LEFT JOIN LATERAL (
       SELECT a.id,a.absence_type,a.starts_on,a.ends_on
       FROM staff_absences a
       WHERE a.organization_id=m.organization_id AND a.user_id=u.id
         AND a.status='approved' AND CURRENT_DATE BETWEEN a.starts_on AND a.ends_on
       ORDER BY a.starts_on DESC,a.created_at DESC LIMIT 1
     ) absence ON true
     LEFT JOIN LATERAL (
       SELECT a.absence_type,a.starts_on,a.ends_on
       FROM staff_absences a
       WHERE a.organization_id=m.organization_id AND a.user_id=u.id
         AND a.status='approved' AND a.ends_on>=CURRENT_DATE
       ORDER BY a.starts_on ASC,a.created_at DESC LIMIT 1
     ) next_absence ON true
     LEFT JOIN objects o ON o.id=sa.object_id AND o.organization_id=sa.organization_id
     LEFT JOIN users updater ON updater.id=sa.updated_by
     WHERE m.organization_id=$1 AND m.is_active=true
       AND ($6::boolean=true OR u.id=$5)
     GROUP BY u.id,u.full_name,m.role,sa.status,sa.reason,sa.object_id,sa.available_until,o.id,o.name,updater.full_name,
       absence.id,absence.absence_type,absence.starts_on,absence.ends_on,
       next_absence.absence_type,next_absence.starts_on,next_absence.ends_on
     ORDER BY active DESC,overdue DESC,u.full_name`,
    [req.user.organization_id, from, to, req.user.role, req.user.id, canViewTeam, canViewTeamWorkload, canViewOwnWorkload]
  );
  res.json({ from, to, items: result.rows });
});

router.get("/tickets/:id/history", requireAuth, requireTicketWorkspace, requirePermission("tickets.view"), async (req, res) => {
  const result = await query(
    `SELECT a.id,a.action,a.created_at,a.details,actor.full_name AS actor_name,
       from_user.full_name AS from_name,
       COALESCE(to_user.full_name,claimed_user.full_name) AS to_name
     FROM activity_log a
     JOIN tickets t ON t.id=a.entity_id AND t.organization_id=a.organization_id
     LEFT JOIN users actor ON actor.id=a.actor_id
     LEFT JOIN users from_user ON from_user.id=NULLIF(a.details->>'fromAssigneeId','')::uuid
     LEFT JOIN users to_user ON to_user.id=NULLIF(a.details->>'toAssigneeId','')::uuid
     LEFT JOIN users claimed_user ON claimed_user.id=NULLIF(a.details->>'assigneeId','')::uuid
     WHERE a.organization_id=$1 AND a.entity_type='ticket' AND a.entity_id=$2
       AND a.action IN ('ticket.created','ticket.created_public','ticket.claimed','ticket.assignee_changed','ticket.transferred','ticket.updated','ticket.team_assigned','ticket.participant_accepted','ticket.participant_declined')
       AND (
         $5::boolean OR t.assignee_id=$4 OR t.created_by=$4
         OR EXISTS (SELECT 1 FROM ticket_assignees ta WHERE ta.organization_id=t.organization_id AND ta.ticket_id=t.id AND ta.user_id=$4 AND ta.assignment_status IN ('pending','accepted'))
         OR (t.status='new' AND t.assignee_id IS NULL AND (
           t.department_folder_id IS NULL
           OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=t.organization_id AND fm.folder_id=t.department_folder_id AND fm.user_id=$4)
           OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=t.organization_id AND f.id=t.department_folder_id AND f.manager_id=$4)
         ))
         OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=t.organization_id AND fm.folder_id=t.department_folder_id AND fm.user_id=$4)
         OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=t.organization_id AND f.id=t.department_folder_id AND f.manager_id=$4)
       )
       AND ($3='admin' OR t.object_id IS NULL OR serviceflow_can_access_object($1,$4,t.object_id))
     ORDER BY a.created_at DESC LIMIT 100`,
    [req.user.organization_id, req.params.id, req.user.role, req.user.id, req.user.role === "admin" || (req.user.permissions?.["tickets.view"] === true && req.user.permissions?.["tickets.view_all"] === true)]
  );
  res.json({ items: result.rows });
});

router.get("/team/transfer-targets", requireAuth, requireTicketWorkspace, requirePermission("tickets.transfer"), async (req, res) => {
  const parsed = z.object({ ticketId: z.string().uuid() }).safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "Не указана корректная заявка" });
  const ticket = await query(
    `SELECT id,object_id,status,department_folder_id FROM tickets
     WHERE id=$1 AND organization_id=$2 AND assignee_id=$3
       AND status NOT IN ('completed','cancelled')
       AND ($4='admin' OR object_id IS NULL OR serviceflow_can_access_object($2,$3,object_id))`,
    [parsed.data.ticketId, req.user.organization_id, req.user.id, req.user.role]
  );
  if (!ticket.rowCount) return res.status(404).json({ error: "Заявка не найдена или недоступна" });
  const result = await query(
    `SELECT u.id,u.full_name
     FROM memberships m JOIN users u ON u.id=m.user_id
     WHERE m.organization_id=$1 AND m.is_active=true AND u.is_active=true AND m.user_id<>$2
       AND (m.role='admin' OR (m.permissions @> '{"tickets.view":true}'::jsonb AND m.permissions @> '{"tickets.transfer":true}'::jsonb))
       AND serviceflow_can_access_object($1,m.user_id,$3)
       AND ($4::uuid IS NULL OR m.role='admin'
         OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=$1 AND fm.folder_id=$4 AND fm.user_id=m.user_id)
         OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=$1 AND f.id=$4 AND f.manager_id=m.user_id))
     ORDER BY u.full_name`,
    [req.user.organization_id, req.user.id, ticket.rows[0].object_id, ticket.rows[0].department_folder_id]
  );
  res.json({ items: result.rows });
});

router.get("/ticket-transfer-offers", requireAuth, requireTicketWorkspace, requirePermission("tickets.view"), async (req, res) => {
  const direction = req.query.direction === "outgoing" ? "outgoing" : "incoming";
  const userColumn = direction === "outgoing" ? "o.from_user_id" : "o.to_user_id";
  await query(
    `UPDATE ticket_transfer_offers o SET status='cancelled',responded_at=now()
     FROM tickets t
     WHERE t.id=o.ticket_id AND t.organization_id=o.organization_id
       AND o.organization_id=$1 AND ${userColumn}=$2 AND o.status='pending' AND t.workspace=$3
       AND NOT serviceflow_can_access_object($1,$2,t.object_id)`,
    [req.user.organization_id, req.user.id, req.ticketWorkspace]
  );
  const result = await query(
    `SELECT o.id,o.ticket_id,o.from_user_id,o.to_user_id,o.message,o.status,o.created_at,o.responded_at,
       t.number AS ticket_number,t.title AS ticket_title,t.status AS ticket_status,
       f.full_name AS from_name,to_user.full_name AS to_name
     FROM ticket_transfer_offers o
     JOIN tickets t ON t.id=o.ticket_id AND t.organization_id=o.organization_id
     JOIN users f ON f.id=o.from_user_id
     JOIN users to_user ON to_user.id=o.to_user_id
     WHERE o.organization_id=$1 AND ${userColumn}=$2 AND t.workspace=$3
       AND serviceflow_can_access_object($1,$2,t.object_id)
     ORDER BY o.created_at DESC LIMIT 100`,
    [req.user.organization_id, req.user.id, req.ticketWorkspace]
  );
  res.json({ items: result.rows });
});

router.post("/tickets/:id/transfer-offers", requireAuth, requireTicketWorkspace, requirePermission("tickets.transfer"), async (req, res) => {
  const parsed = z.object({
    targetUserId: z.string().uuid(),
    message: z.string().trim().max(500).optional().default("")
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Выберите коллегу для передачи заявки" });
  if (parsed.data.targetUserId === req.user.id) return res.status(400).json({ error: "Нельзя передать заявку самому себе" });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const ticket = await client.query(
      "SELECT id,number,title,status,assignee_id,object_id,department_folder_id FROM tickets WHERE id=$1 AND organization_id=$2 FOR UPDATE",
      [req.params.id, req.user.organization_id]
    );
    if (!ticket.rowCount) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Заявка не найдена" }); }
    const t = ticket.rows[0];
    if (["completed", "cancelled"].includes(t.status)) { await client.query("ROLLBACK"); return res.status(409).json({ error: "Завершённую заявку нельзя передать" }); }
    if (t.assignee_id !== req.user.id) { await client.query("ROLLBACK"); return res.status(403).json({ error: "Передать заявку может только её текущий исполнитель" }); }

    const senderScope = await client.query(
      "SELECT serviceflow_can_access_object($1,$2,$3) AS allowed",
      [req.user.organization_id, req.user.id, t.object_id]
    );
    if (!senderScope.rows[0].allowed) {
      await client.query("ROLLBACK");
      return res.status(403).json({ error: "У вас нет доступа к объекту этой заявки" });
    }

    const target = await client.query(
      `SELECT m.user_id FROM memberships m JOIN users u ON u.id=m.user_id
       WHERE m.organization_id=$1 AND m.user_id=$2 AND m.is_active=true AND u.is_active=true
         AND (m.role='admin' OR (m.permissions @> '{"tickets.view":true}'::jsonb AND m.permissions @> '{"tickets.transfer":true}'::jsonb))
         AND serviceflow_can_access_object($1,$2,$3)
         AND ($4::uuid IS NULL OR m.role='admin'
           OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=$1 AND fm.folder_id=$4 AND fm.user_id=m.user_id)
           OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=$1 AND f.id=$4 AND f.manager_id=m.user_id))`,
      [req.user.organization_id, parsed.data.targetUserId, t.object_id, t.department_folder_id]
    );
    if (!target.rowCount) { await client.query("ROLLBACK"); return res.status(400).json({ error: "Коллега не может принимать заявки или не имеет доступа к объекту" }); }

    const offer = await client.query(
      `INSERT INTO ticket_transfer_offers(organization_id,ticket_id,from_user_id,to_user_id,message)
       VALUES($1,$2,$3,$4,$5) RETURNING id,status,created_at`,
      [req.user.organization_id, t.id, req.user.id, parsed.data.targetUserId, parsed.data.message]
    );
    await client.query(
      "INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) VALUES($1,$2,'Предложение принять заявку',$3,'ticket',$4)",
      [req.user.organization_id, parsed.data.targetUserId, `Коллега предлагает принять заявку #${t.number}: ${t.title}`, t.id]
    );
    await client.query("COMMIT");
    res.status(201).json({ ...offer.rows[0], ticketId: t.id, targetUserId: parsed.data.targetUserId });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error.code === "23505") return res.status(409).json({ error: "По этой заявке уже ожидается ответ на другое предложение" });
    throw error;
  } finally { client.release(); }
});

router.post("/tickets/:id/transfer-offers/:offerId/respond", requireAuth, requireTicketWorkspace, requirePermission("tickets.transfer"), async (req, res) => {
  const parsed = z.object({ decision: z.enum(["accept", "reject"]) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Выберите принять или отклонить предложение" });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const offerResult = await client.query(
      `SELECT o.*,t.status AS ticket_status,t.assignee_id,t.number,t.title,t.object_id,t.planned_at,t.department_folder_id
       FROM ticket_transfer_offers o JOIN tickets t ON t.id=o.ticket_id AND t.organization_id=o.organization_id
       WHERE o.id=$1 AND o.ticket_id=$2 AND o.organization_id=$3 FOR UPDATE OF o,t`,
      [req.params.offerId, req.params.id, req.user.organization_id]
    );
    if (!offerResult.rowCount) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Предложение не найдено" }); }
    const offer = offerResult.rows[0];
    if (offer.to_user_id !== req.user.id) { await client.query("ROLLBACK"); return res.status(403).json({ error: "Ответить на предложение может только выбранный коллега" }); }
    if (offer.status !== "pending") { await client.query("ROLLBACK"); return res.status(409).json({ error: "Предложение уже обработано" }); }
    if (offer.assignee_id !== offer.from_user_id || ["completed", "cancelled"].includes(offer.ticket_status)) {
      await client.query("UPDATE ticket_transfer_offers SET status='cancelled',responded_at=now() WHERE id=$1", [offer.id]);
      await client.query("COMMIT");
      return res.status(409).json({ error: "Заявка уже изменила исполнителя или статус. Предложение отменено." });
    }
    const scope = await client.query(
      "SELECT ($3::uuid IS NULL OR serviceflow_can_access_object($1,$2,$3)) AS allowed",
      [req.user.organization_id, req.user.id, offer.object_id]
    );
    if (!scope.rows[0].allowed) {
      await client.query("UPDATE ticket_transfer_offers SET status='cancelled',responded_at=now() WHERE id=$1", [offer.id]);
      await client.query("COMMIT");
      return res.status(409).json({ error: "Доступ к объекту изменён. Предложение отменено." });
    }
    if (offer.department_folder_id) {
      const departmentMember = await client.query(
        `SELECT m.user_id FROM memberships m WHERE m.organization_id=$1 AND m.user_id=$2
         AND (m.role='admin' OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=$1 AND fm.folder_id=$3 AND fm.user_id=m.user_id)
           OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=$1 AND f.id=$3 AND f.manager_id=m.user_id))`,
        [req.user.organization_id, req.user.id, offer.department_folder_id]
      );
      if (!departmentMember.rowCount) {
        await client.query("UPDATE ticket_transfer_offers SET status='cancelled',responded_at=now() WHERE id=$1", [offer.id]);
        await client.query("COMMIT");
        return res.status(409).json({ error: "Вы больше не входите в подразделение этой заявки. Предложение отменено." });
      }
    }

    if (parsed.data.decision === "accept") {
      const absence=await client.query(
        `SELECT id FROM staff_absences
         WHERE organization_id=$1 AND user_id=$2 AND status='approved'
           AND COALESCE($3::date,CURRENT_DATE) BETWEEN starts_on AND ends_on
         LIMIT 1 FOR UPDATE`,
        [req.user.organization_id,req.user.id,offer.planned_at]
      );
      if(absence.rowCount){
        await client.query("ROLLBACK");
        return res.status(409).json({error:"Нельзя принять передачу: плановый выезд попадает на период вашего отсутствия. Попросите изменить дату или выбрать другого исполнителя."});
      }
      await client.query(
        "UPDATE tickets SET assignee_id=$1,status=CASE WHEN status='new' THEN 'accepted' ELSE status END,updated_at=now() WHERE id=$2 AND organization_id=$3",
        [req.user.id, offer.ticket_id, req.user.organization_id]
      );
      await client.query(
        "INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'ticket.transferred','ticket',$3,$4)",
        [req.user.organization_id, req.user.id, offer.ticket_id, JSON.stringify({ fromAssigneeId: offer.from_user_id, toAssigneeId: req.user.id, offerId: offer.id })]
      );
    }
    await client.query(
      "UPDATE ticket_transfer_offers SET status=$2,responded_at=now() WHERE id=$1",
      [offer.id, parsed.data.decision === "accept" ? "accepted" : "rejected"]
    );
    await client.query(
      "INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id) VALUES($1,$2,$3,$4,'ticket',$5)",
      [req.user.organization_id, offer.from_user_id,
        parsed.data.decision === "accept" ? "Коллега принял заявку" : "Коллега отклонил передачу заявки",
        `Заявка #${offer.number}: ${offer.title}`, offer.ticket_id]
    );
    await client.query("COMMIT");
    res.json({ decision: parsed.data.decision, ticketId: offer.ticket_id, assigneeId: parsed.data.decision === "accept" ? req.user.id : offer.from_user_id });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
});



router.get("/team/absences", requireAuth, async (req, res) => {
  const managesOthers = req.user.role === "admin" || req.user.permissions?.["team.availability.manage"] === true;
  const result = await query(
    `SELECT a.id,a.user_id,u.full_name,a.absence_type,a.starts_on,a.ends_on,a.status,
       CASE WHEN a.absence_type='sick_leave' THEN '' ELSE a.note END AS note,
       a.requested_by,a.reviewed_by,a.reviewed_at,a.review_note,a.created_at,
       requester.full_name AS requester_name,reviewer.full_name AS reviewer_name
     FROM staff_absences a
     JOIN users u ON u.id=a.user_id
     LEFT JOIN users requester ON requester.id=a.requested_by
     LEFT JOIN users reviewer ON reviewer.id=a.reviewed_by
     WHERE a.organization_id=$1 AND ($2::boolean OR a.user_id=$3)
       AND a.status NOT IN ('cancelled')
     ORDER BY a.starts_on DESC,a.created_at DESC
     LIMIT 500`,
    [req.user.organization_id, managesOthers, req.user.id]
  );
  res.json({ items: result.rows });
});

router.post("/team/absences", requireAuth, async (req, res) => {
  const parsed = z.object({
    targetUserId: z.string().uuid().optional(),
    type: z.enum(["vacation","sick_leave","day_off"]),
    startsOn: z.string().refine(isValidDateInput),
    endsOn: z.string().refine(isValidDateInput),
    note: z.string().trim().max(500).optional().default("")
  }).strict().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Укажите тип отсутствия и корректный период" });
  const v=parsed.data;
  if (v.startsOn > v.endsOn) return res.status(400).json({ error: "Дата начала не может быть позже даты окончания" });
  const targetUserId=v.targetUserId||req.user.id;
  const managesOthers=req.user.role==="admin"||req.user.permissions?.["team.availability.manage"]===true;
  if(targetUserId!==req.user.id&&!managesOthers)return res.status(403).json({error:"Нельзя оформлять отсутствие за другого сотрудника"});
  const member=await query(
    "SELECT 1 FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.organization_id=$1 AND m.user_id=$2 AND m.is_active=true AND u.is_active=true",
    [req.user.organization_id,targetUserId]
  );
  if(!member.rowCount)return res.status(404).json({error:"Сотрудник не найден или заблокирован"});
  const status=targetUserId!==req.user.id||v.type==="sick_leave"?"approved":"pending";
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    await client.query(
      "SELECT user_id FROM memberships WHERE organization_id=$1 AND user_id=$2 AND is_active=true FOR UPDATE",
      [req.user.organization_id,targetUserId]
    );
    const overlap=await client.query(
      `SELECT id FROM staff_absences
       WHERE organization_id=$1 AND user_id=$2 AND status IN ('pending','approved')
         AND daterange(starts_on,ends_on,'[]') && daterange($3::date,$4::date,'[]')
       FOR UPDATE`,
      [req.user.organization_id,targetUserId,v.startsOn,v.endsOn]
    );
    if(overlap.rowCount){await client.query("ROLLBACK");return res.status(409).json({error:"Этот период пересекается с другим отсутствием сотрудника"});}
    const inserted=await client.query(
      `INSERT INTO staff_absences(organization_id,user_id,absence_type,starts_on,ends_on,status,note,requested_by,reviewed_by,reviewed_at)
       VALUES($1,$2,$3,$4::date,$5::date,$6,$7,$8,$9,CASE WHEN $6='approved' THEN now() ELSE NULL END)
       RETURNING id,user_id,absence_type,starts_on,ends_on,status,note,requested_by,reviewed_by,reviewed_at,created_at`,
      [req.user.organization_id,targetUserId,v.type,v.startsOn,v.endsOn,status,v.type==="sick_leave"?"":v.note,req.user.id,status==="approved"?req.user.id:null]
    );
    const scheduleConflicts=status==="approved"
      ?await notifyAbsenceScheduleConflicts(client,{organizationId:req.user.organization_id,userId:targetUserId,startsOn:v.startsOn,endsOn:v.endsOn,absenceId:inserted.rows[0].id})
      :0;
    if(status==="pending"){
      await client.query(
        `INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id,category)
         SELECT $1,m.user_id,'Запрос на отсутствие',$2,'staff_absence',$3,'team'
         FROM memberships m
         WHERE m.organization_id=$1 AND m.is_active=true
           AND (m.role='admin' OR m.permissions @> '{"team.availability.manage":true}'::jsonb)`,
        [req.user.organization_id,`Сотрудник запросил ${v.type==="vacation"?"отпуск":"отгул"}: ${v.startsOn} — ${v.endsOn}`,inserted.rows[0].id]
      );
    }else{
      await client.query(
        `INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id,category)
         SELECT $1,m.user_id,$2,$3,'staff_absence',$4,'team'
         FROM memberships m
         WHERE m.organization_id=$1 AND m.is_active=true AND m.user_id<>$5
           AND (m.role='admin' OR m.permissions @> '{"team.availability.manage":true}'::jsonb)`,
        [req.user.organization_id,v.type==="sick_leave"?"Сообщение о больничном":"Отсутствие сотрудника зарегистрировано",
         `Период: ${v.startsOn} — ${v.endsOn}`,inserted.rows[0].id,targetUserId]
      );
    }
    await client.query(
      "INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'staff.absence_created','staff_absence',$3,$4)",
      [req.user.organization_id,req.user.id,inserted.rows[0].id,JSON.stringify({userId:targetUserId,type:v.type,startsOn:v.startsOn,endsOn:v.endsOn,status})]
    );
    await client.query("COMMIT");
    res.status(201).json({...inserted.rows[0],note:v.type==="sick_leave"?"":inserted.rows[0].note,scheduleConflicts});
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});

router.post("/team/absences/:id/review", requireAuth, async (req, res) => {
  if(req.user.role!=="admin"&&req.user.permissions?.["team.availability.manage"]!==true)
    return res.status(403).json({error:"Нет права согласовывать отсутствие сотрудников"});
  const parsed=z.object({decision:z.enum(["approve","reject"]),reason:z.string().trim().max(500).optional().default("")}).strict().safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Укажите решение"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const lookup=await client.query(
      "SELECT user_id FROM staff_absences WHERE id=$1 AND organization_id=$2",
      [req.params.id,req.user.organization_id]
    );
    if(!lookup.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Запрос не найден"});}
    await client.query(
      "SELECT user_id FROM memberships WHERE organization_id=$1 AND user_id=$2 AND is_active=true FOR UPDATE",
      [req.user.organization_id,lookup.rows[0].user_id]
    );
    const current=await client.query(
      "SELECT * FROM staff_absences WHERE id=$1 AND organization_id=$2 FOR UPDATE",
      [req.params.id,req.user.organization_id]
    );
    if(!current.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Запрос не найден"});}
    const absence=current.rows[0];
    if(absence.status!=="pending"){await client.query("ROLLBACK");return res.status(409).json({error:"Этот запрос уже обработан"});}
    if(parsed.data.decision==="approve"){
      const overlap=await client.query(
        `SELECT id FROM staff_absences WHERE organization_id=$1 AND user_id=$2 AND id<>$3
         AND status='approved' AND daterange(starts_on,ends_on,'[]') && daterange($4::date,$5::date,'[]') FOR UPDATE`,
        [req.user.organization_id,absence.user_id,absence.id,absence.starts_on,absence.ends_on]
      );
      if(overlap.rowCount){await client.query("ROLLBACK");return res.status(409).json({error:"У сотрудника уже есть согласованное отсутствие на эти даты"});}
    }
    const status=parsed.data.decision==="approve"?"approved":"rejected";
    await client.query(
      "UPDATE staff_absences SET status=$1,reviewed_by=$2,reviewed_at=now(),review_note=$3,updated_at=now() WHERE id=$4",
      [status,req.user.id,parsed.data.reason,absence.id]
    );
    const scheduleConflicts=status==="approved"
      ?await notifyAbsenceScheduleConflicts(client,{organizationId:req.user.organization_id,userId:absence.user_id,startsOn:absence.starts_on,endsOn:absence.ends_on,absenceId:absence.id})
      :0;
    await client.query(
      "INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id,category) VALUES($1,$2,$3,$4,'staff_absence',$5,'team')",
      [req.user.organization_id,absence.user_id,status==="approved"?"Отсутствие согласовано":"Запрос на отсутствие отклонён",
       `${absence.starts_on} — ${absence.ends_on}${parsed.data.reason?`. ${parsed.data.reason}`:""}`,absence.id]
    );
    await client.query(
      "INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,$3,'staff_absence',$4,$5)",
      [req.user.organization_id,req.user.id,`staff.absence_${status}`,absence.id,JSON.stringify({userId:absence.user_id,reason:parsed.data.reason})]
    );
    await client.query("COMMIT");
    res.json({id:absence.id,status,reviewedBy:req.user.id,scheduleConflicts});
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});

router.post("/team/absences/:id/cancel", requireAuth, async (req, res) => {
  const managesOthers=req.user.role==="admin"||req.user.permissions?.["team.availability.manage"]===true;
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const current=await client.query(
      "SELECT id,user_id,status FROM staff_absences WHERE id=$1 AND organization_id=$2 FOR UPDATE",
      [req.params.id,req.user.organization_id]
    );
    if(!current.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Активный запрос не найден или недоступен"});}
    const absence=current.rows[0];
    if(absence.user_id!==req.user.id&&!managesOthers){
      await client.query("ROLLBACK");
      return res.status(404).json({error:"Активный запрос не найден или недоступен"});
    }
    if(!["pending","approved"].includes(absence.status)){
      await client.query("ROLLBACK");
      return res.status(409).json({error:"Это отсутствие уже обработано"});
    }
    await client.query(
      "UPDATE staff_absences SET status='cancelled',updated_at=now() WHERE id=$1 AND organization_id=$2",
      [absence.id,req.user.organization_id]
    );
    await client.query(
      "INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'staff.absence_cancelled','staff_absence',$3,$4)",
      [req.user.organization_id,req.user.id,absence.id,JSON.stringify({userId:absence.user_id,previousStatus:absence.status})]
    );
    await client.query("COMMIT");
    res.json({cancelled:true});
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});


router.get("/tickets/:id/participants", requireAuth, requireTicketWorkspace, requirePermission("tickets.view"), async (req, res) => {
  const ticket = await canReadCollaborativeTicket(pool, req, req.params.id);
  if (!ticket) return res.status(404).json({ error: "Заявка не найдена или недоступна" });
  const result = await query(
    `SELECT ta.id,ta.user_id,ta.assignment_status,ta.is_lead,ta.assignment_source,
       ta.team_id,ta.team_name_snapshot,ta.created_at,ta.responded_at,
       u.full_name,assigner.full_name AS assigned_by_name
     FROM ticket_assignees ta
     JOIN users u ON u.id=ta.user_id
     LEFT JOIN users assigner ON assigner.id=ta.assigned_by
     WHERE ta.organization_id=$1 AND ta.ticket_id=$2
     ORDER BY ta.is_lead DESC,ta.created_at,u.full_name`,
    [req.user.organization_id, req.params.id]
  );
  res.json({ items: result.rows });
});

router.post("/tickets/:id/team-assignment", requireAuth, requireTicketWorkspace, requirePermission("tickets.assign"), async (req, res) => {
  const parsed = z.object({
    teamId: z.string().uuid().optional(),
    teamName: z.string().trim().min(2).max(100).optional(),
    memberIds: z.array(z.string().uuid()).min(2).max(100).optional(),
    leadUserId: z.string().uuid()
  }).strict().superRefine((value, context) => {
    if (value.teamId && (value.teamName !== undefined || value.memberIds !== undefined)) {
      context.addIssue({ code: "custom", message: "Выберите постоянную или временную бригаду" });
    }
    if (!value.teamId && (!value.teamName || !value.memberIds || new Set(value.memberIds).size !== value.memberIds.length)) {
      context.addIssue({ code: "custom", message: "Для временной бригады укажите название и уникальный список участников" });
    }
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Выберите постоянную бригаду или задайте название и состав временной, затем укажите основного исполнителя" });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const visibleTicket = await canReadCollaborativeTicket(client, req, req.params.id);
    if (!visibleTicket) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Заявка не найдена или недоступна" });
    }
    const ticketResult = await client.query(
      `SELECT id,number,title,status,assignee_id,object_id,planned_at,department_folder_id
       FROM tickets WHERE id=$1 AND organization_id=$2 FOR UPDATE`,
      [req.params.id, req.user.organization_id]
    );
    if (!ticketResult.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Заявка не найдена" });
    }
    const ticket = ticketResult.rows[0];
    if (["completed","cancelled","in_progress","waiting_equipment"].includes(ticket.status)) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Состав бригады можно назначить до начала выполнения заявки" });
    }
    let teamId = parsed.data.teamId || null;
    let teamName = parsed.data.teamName || "";
    let teamMemberRows = [];
    if (teamId) {
      const team = await client.query(
        `SELECT t.id,t.name,tm.user_id,u.full_name
         FROM staff_teams t
         JOIN staff_team_members tm ON tm.team_id=t.id AND tm.organization_id=t.organization_id AND tm.removed_at IS NULL
         JOIN memberships m ON m.organization_id=tm.organization_id AND m.user_id=tm.user_id AND m.is_active=true
         JOIN users u ON u.id=tm.user_id AND u.is_active=true
         WHERE t.id=$1 AND t.organization_id=$2 AND t.is_active=true
         ORDER BY tm.added_at,u.full_name`,
        [teamId, req.user.organization_id]
      );
      if (!team.rowCount) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "Активная бригада с участниками не найдена" });
      }
      teamName = team.rows[0].name;
      teamMemberRows = team.rows;
    } else {
      const members = await client.query(
        `SELECT m.user_id,u.full_name
         FROM memberships m JOIN users u ON u.id=m.user_id
         WHERE m.organization_id=$1 AND m.user_id=ANY($2::uuid[]) AND m.is_active=true AND u.is_active=true
         ORDER BY u.full_name`,
        [req.user.organization_id, parsed.data.memberIds]
      );
      if (members.rowCount !== parsed.data.memberIds.length) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "Во временную бригаду можно добавить только активных сотрудников своей организации" });
      }
      teamMemberRows = members.rows;
    }
    const teamMembers = [...new Set(teamMemberRows.map(row => row.user_id))];
    if (!teamMembers.includes(parsed.data.leadUserId)) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Основной исполнитель должен входить в выбранную бригаду" });
    }
    const eligible = await client.query(
      `SELECT m.user_id,u.full_name,
         EXISTS (
           SELECT 1 FROM staff_absences a
           WHERE a.organization_id=m.organization_id AND a.user_id=m.user_id AND a.status='approved'
             AND COALESCE($4::date,CURRENT_DATE) BETWEEN a.starts_on AND a.ends_on
         ) AS absent,
         COALESCE(sa.status,'available') AS availability_status,
         sa.available_until
       FROM memberships m JOIN users u ON u.id=m.user_id
       LEFT JOIN staff_availability sa ON sa.organization_id=m.organization_id AND sa.user_id=m.user_id
       WHERE m.organization_id=$1 AND m.user_id=ANY($2::uuid[]) AND m.is_active=true AND u.is_active=true
         AND (m.role='admin' OR m.permissions @> '{"tickets.view":true}'::jsonb)
         AND serviceflow_can_access_object($1,m.user_id,$3)
         AND ($5::uuid IS NULL OR m.role='admin'
           OR EXISTS (SELECT 1 FROM organization_folder_members fm WHERE fm.organization_id=$1 AND fm.folder_id=$5 AND fm.user_id=m.user_id)
           OR EXISTS (SELECT 1 FROM organization_folders f WHERE f.organization_id=$1 AND f.id=$5 AND f.manager_id=m.user_id))`,
      [req.user.organization_id, teamMembers, ticket.object_id, ticket.planned_at, ticket.department_folder_id]
    );
    const eligibleById = new Map(eligible.rows.map(row => [row.user_id,row]));
    const teamMemberById = new Map(teamMemberRows.map(row => [row.user_id,row]));
    const excluded = teamMembers.map(id => {
      const row = eligibleById.get(id);
      if (!row) return { userId: id, fullName: teamMemberById.get(id)?.full_name || "Сотрудник", reason: "no_access" };
      if (row.absent) return { userId: id, fullName: row.full_name, reason: "absence" };
      if (row.availability_status === "unavailable") return { userId: id, fullName: row.full_name, reason: "unavailable" };
      return null;
    }).filter(Boolean);
    const eligibleIds = teamMembers.filter(id => eligibleById.has(id) && !excluded.some(item => item.userId === id));
    if (eligibleIds.length === 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "В бригаде сейчас нет доступных участников", excluded });
    }
    const effectiveLeadUserId = eligibleIds.includes(parsed.data.leadUserId) ? parsed.data.leadUserId : eligibleIds[0];
    const leadReassigned = effectiveLeadUserId !== parsed.data.leadUserId;
    await client.query(
      `UPDATE ticket_assignees SET assignment_status='removed',removed_at=now(),updated_at=now()
       WHERE organization_id=$1 AND ticket_id=$2 AND assignment_status IN ('pending','accepted')`,
      [req.user.organization_id, req.params.id]
    );
    await client.query(
      `UPDATE tickets SET assignee_id=NULL,status=CASE WHEN status='accepted' THEN 'new' ELSE status END,updated_at=now()
       WHERE id=$1 AND organization_id=$2`,
      [req.params.id, req.user.organization_id]
    );
    await client.query(
      `INSERT INTO ticket_assignees
       (organization_id,ticket_id,user_id,team_id,team_name_snapshot,assignment_source,assignment_status,is_lead,assigned_by)
       SELECT $1,$2,member_id,$3,$4,'team','pending',member_id=$5,$6
       FROM unnest($7::uuid[]) AS member_id`,
      [req.user.organization_id, req.params.id, teamId, teamName, effectiveLeadUserId, req.user.id, eligibleIds]
    );
    await client.query(
      `INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details)
       VALUES($1,$2,'ticket.team_assigned','ticket',$3,$4)`,
      [req.user.organization_id, req.user.id, req.params.id,
       JSON.stringify({ teamId, teamName, temporary: !teamId, leadUserId: effectiveLeadUserId, requestedLeadUserId: parsed.data.leadUserId, leadReassigned, participantIds: eligibleIds, excluded })]
    );
    await client.query(
      `INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id,category)
       SELECT $1,member_id,'Вас добавили в бригаду по заявке',$2,'ticket',$3,'ticket_assigned'
       FROM unnest($4::uuid[]) AS member_id`,
      [req.user.organization_id, `Заявка #${ticket.number}: ${ticket.title}. Подтвердите участие.`, req.params.id, eligibleIds]
    );
    if (ticket.assignee_id && !eligibleIds.includes(ticket.assignee_id)) {
      await client.query(
        `INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id,category)
         VALUES($1,$2,'Изменён состав исполнителей заявки',$3,'ticket',$4,'ticket_reassigned')`,
        [req.user.organization_id, ticket.assignee_id, `Заявка #${ticket.number} передана бригаде «${teamName}».`, req.params.id]
      );
    }
    const participants = await client.query(
      `SELECT ta.id,ta.user_id,ta.assignment_status,ta.is_lead,ta.team_id,ta.team_name_snapshot,u.full_name
       FROM ticket_assignees ta JOIN users u ON u.id=ta.user_id
       WHERE ta.organization_id=$1 AND ta.ticket_id=$2
       ORDER BY ta.is_lead DESC,u.full_name`,
      [req.user.organization_id, req.params.id]
    );
    await client.query("COMMIT");
    res.status(201).json({ items: participants.rows, excluded, leadReassigned, leadUserId: effectiveLeadUserId });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
});

router.post("/tickets/:id/participants/:participantId/respond", requireAuth, requireTicketWorkspace, requirePermission("tickets.view"), async (req, res) => {
  const parsed = z.object({ decision: z.enum(["accept","decline"]) }).strict().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Выберите принять или отклонить участие" });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const visibleTicket = await canReadCollaborativeTicket(client, req, req.params.id);
    if (!visibleTicket) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Заявка не найдена или недоступна" });
    }
    const participant = await client.query(
      `SELECT ta.*,t.status AS ticket_status,t.assignee_id,t.number,t.title
       FROM ticket_assignees ta JOIN tickets t ON t.id=ta.ticket_id AND t.organization_id=ta.organization_id
       WHERE ta.id=$1 AND ta.ticket_id=$2 AND ta.organization_id=$3 AND ta.user_id=$4
       FOR UPDATE OF ta,t`,
      [req.params.participantId, req.params.id, req.user.organization_id, req.user.id]
    );
    if (!participant.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Ваше приглашение к заявке не найдено" });
    }
    const row = participant.rows[0];
    if (row.assignment_status !== "pending") {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "На это приглашение уже дан ответ" });
    }
    if (["completed","cancelled"].includes(row.ticket_status)) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Заявка уже завершена или отменена" });
    }
    if (parsed.data.decision === "accept" && row.is_lead && row.assignee_id && row.assignee_id !== req.user.id) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Основной исполнитель уже назначен. Обновите заявку." });
    }
    const updated = await client.query(
      `UPDATE ticket_assignees SET assignment_status=$1,responded_at=now(),updated_at=now(),
         is_lead=CASE WHEN $1='declined' AND is_lead THEN false ELSE is_lead END
       WHERE id=$2 RETURNING id,user_id,assignment_status,is_lead`,
      [parsed.data.decision === "accept" ? "accepted" : "declined", req.params.participantId]
    );
    if (parsed.data.decision === "decline" && row.is_lead) {
      const replacement = await client.query(
        `SELECT id,user_id FROM ticket_assignees
         WHERE organization_id=$1 AND ticket_id=$2 AND assignment_status='accepted'
         ORDER BY created_at,id LIMIT 1 FOR UPDATE`,
        [req.user.organization_id, req.params.id]
      );
      if (replacement.rowCount) {
        await client.query("UPDATE ticket_assignees SET is_lead=false,updated_at=now() WHERE organization_id=$1 AND ticket_id=$2 AND is_lead=true AND id<>$3",[req.user.organization_id,req.params.id,replacement.rows[0].id]);
        await client.query("UPDATE ticket_assignees SET is_lead=true,updated_at=now() WHERE id=$1",[replacement.rows[0].id]);
        await client.query(
          `UPDATE tickets SET assignee_id=$1,status=CASE WHEN status='new' THEN 'accepted' ELSE status END,updated_at=now()
           WHERE id=$2 AND organization_id=$3 AND assignee_id IS NULL`,
          [replacement.rows[0].user_id, req.params.id, req.user.organization_id]
        );
      }
    } else if (parsed.data.decision === "accept" && (row.is_lead || !row.assignee_id)) {
      const currentLead = await client.query(
        `SELECT 1 FROM ticket_assignees
         WHERE organization_id=$1 AND ticket_id=$2 AND is_lead=true AND assignment_status='accepted' LIMIT 1`,
        [req.user.organization_id, req.params.id]
      );
      const pendingDesignatedLead = !row.is_lead && !currentLead.rowCount ? await client.query(
        `SELECT 1 FROM ticket_assignees
         WHERE organization_id=$1 AND ticket_id=$2 AND id<>$3 AND is_lead=true AND assignment_status='pending' LIMIT 1`,
        [req.user.organization_id, req.params.id, req.params.participantId]
      ) : null;
      if (row.is_lead || (!currentLead.rowCount && !pendingDesignatedLead?.rowCount)) {
        await client.query("UPDATE ticket_assignees SET is_lead=false,updated_at=now() WHERE organization_id=$1 AND ticket_id=$2 AND is_lead=true AND id<>$3",[req.user.organization_id,req.params.id,req.params.participantId]);
        await client.query("UPDATE ticket_assignees SET is_lead=true,updated_at=now() WHERE id=$1",[req.params.participantId]);
        await client.query(
          `UPDATE tickets SET assignee_id=$1,status=CASE WHEN status='new' THEN 'accepted' ELSE status END,updated_at=now()
           WHERE id=$2 AND organization_id=$3 AND (assignee_id IS NULL OR assignee_id=$1)`,
          [req.user.id, req.params.id, req.user.organization_id]
        );
      }
    }
    await client.query(
      `INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details)
       VALUES($1,$2,$3,'ticket',$4,$5)`,
      [req.user.organization_id, req.user.id,
       parsed.data.decision === "accept" ? "ticket.participant_accepted" : "ticket.participant_declined",
       req.params.id, JSON.stringify({ participantId: req.params.participantId, isLead: row.is_lead })]
    );
    if (row.assigned_by && row.assigned_by !== req.user.id) {
      await client.query(
        `INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id,category)
         VALUES($1,$2,$3,$4,'ticket',$5,'ticket_status')`,
        [req.user.organization_id, row.assigned_by,
         parsed.data.decision === "accept" ? "Сотрудник подтвердил участие" : "Сотрудник отказался от заявки",
         `${req.user.full_name}: заявка #${row.number} — ${parsed.data.decision === "accept" ? "участие подтверждено" : "участие отклонено"}.`,
         req.params.id]
      );
    }
    await client.query("COMMIT");
    res.json(updated.rows[0]);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
});

export default router;
