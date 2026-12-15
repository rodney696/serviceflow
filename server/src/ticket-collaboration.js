import { Router } from "express";
import { z } from "zod";
import { pool, query } from "./db.js";
import { requireAuth, requirePermission } from "./auth.js";
import { formatLocalDateInput, isValidDateInput } from "./date-utils.js";

const router = Router();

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
       CASE WHEN sa.available_until IS NOT NULL AND sa.available_until <= now() THEN 'available' ELSE COALESCE(sa.status,'available') END AS availability_status,
       CASE WHEN sa.available_until IS NOT NULL AND sa.available_until <= now() THEN '' ELSE COALESCE(sa.reason,'') END AS availability_reason,
       CASE WHEN o.id IS NOT NULL AND ($4='admin' OR serviceflow_can_access_object($1,$5,o.id)) THEN sa.object_id ELSE NULL END AS availability_object_id,
       CASE WHEN sa.available_until IS NOT NULL AND sa.available_until <= now() THEN NULL ELSE sa.available_until END AS availability_until,
       CASE WHEN o.id IS NOT NULL AND ($4='admin' OR serviceflow_can_access_object($1,$5,o.id)) THEN o.name ELSE NULL END AS availability_object_name,
       updater.full_name AS availability_updated_by
     FROM memberships m
     JOIN users u ON u.id=m.user_id AND u.is_active=true
     LEFT JOIN tickets t ON t.organization_id=m.organization_id AND t.assignee_id=u.id
       AND ($4='admin' OR t.object_id IS NULL OR serviceflow_can_access_object($1,$5,t.object_id))
       AND ($7::boolean OR ($8::boolean AND u.id=$5))
     LEFT JOIN staff_availability sa ON sa.organization_id=m.organization_id AND sa.user_id=u.id
     LEFT JOIN objects o ON o.id=sa.object_id AND o.organization_id=sa.organization_id
     LEFT JOIN users updater ON updater.id=sa.updated_by
     WHERE m.organization_id=$1 AND m.is_active=true
       AND ($6::boolean=true OR u.id=$5)
     GROUP BY u.id,u.full_name,m.role,sa.status,sa.reason,sa.object_id,sa.available_until,o.id,o.name,updater.full_name
     ORDER BY active DESC,overdue DESC,u.full_name`,
    [req.user.organization_id, from, to, req.user.role, req.user.id, canViewTeam, canViewTeamWorkload, canViewOwnWorkload]
  );
  res.json({ from, to, items: result.rows });
});

router.get("/tickets/:id/history", requireAuth, requirePermission("tickets.view"), async (req, res) => {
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
       AND a.action IN ('ticket.created','ticket.claimed','ticket.assignee_changed','ticket.transferred')
       AND ($5::boolean OR t.assignee_id=$4 OR (t.status='new' AND t.assignee_id IS NULL))
       AND ($3='admin' OR t.object_id IS NULL OR serviceflow_can_access_object($1,$4,t.object_id))
     ORDER BY a.created_at DESC LIMIT 100`,
    [req.user.organization_id, req.params.id, req.user.role, req.user.id, req.user.role === "admin" || (req.user.permissions?.["tickets.view"] === true && req.user.permissions?.["tickets.view_all"] === true)]
  );
  res.json({ items: result.rows });
});

router.get("/team/transfer-targets", requireAuth, requirePermission("tickets.transfer"), async (req, res) => {
  const parsed = z.object({ ticketId: z.string().uuid() }).safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "Не указана корректная заявка" });
  const ticket = await query(
    `SELECT id,object_id,status FROM tickets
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
     ORDER BY u.full_name`,
    [req.user.organization_id, req.user.id, ticket.rows[0].object_id]
  );
  res.json({ items: result.rows });
});

router.get("/ticket-transfer-offers", requireAuth, requirePermission("tickets.view"), async (req, res) => {
  const direction = req.query.direction === "outgoing" ? "outgoing" : "incoming";
  const userColumn = direction === "outgoing" ? "o.from_user_id" : "o.to_user_id";
  await query(
    `UPDATE ticket_transfer_offers o SET status='cancelled',responded_at=now()
     FROM tickets t
     WHERE t.id=o.ticket_id AND t.organization_id=o.organization_id
       AND o.organization_id=$1 AND ${userColumn}=$2 AND o.status='pending'
       AND NOT serviceflow_can_access_object($1,$2,t.object_id)`,
    [req.user.organization_id, req.user.id]
  );
  const result = await query(
    `SELECT o.id,o.ticket_id,o.from_user_id,o.to_user_id,o.message,o.status,o.created_at,o.responded_at,
       t.number AS ticket_number,t.title AS ticket_title,t.status AS ticket_status,
       f.full_name AS from_name,to_user.full_name AS to_name
     FROM ticket_transfer_offers o
     JOIN tickets t ON t.id=o.ticket_id AND t.organization_id=o.organization_id
     JOIN users f ON f.id=o.from_user_id
     JOIN users to_user ON to_user.id=o.to_user_id
     WHERE o.organization_id=$1 AND ${userColumn}=$2
       AND serviceflow_can_access_object($1,$2,t.object_id)
     ORDER BY o.created_at DESC LIMIT 100`,
    [req.user.organization_id, req.user.id]
  );
  res.json({ items: result.rows });
});

router.post("/tickets/:id/transfer-offers", requireAuth, requirePermission("tickets.transfer"), async (req, res) => {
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
      "SELECT id,number,title,status,assignee_id,object_id FROM tickets WHERE id=$1 AND organization_id=$2 FOR UPDATE",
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
         AND serviceflow_can_access_object($1,$2,$3)`,
      [req.user.organization_id, parsed.data.targetUserId, t.object_id]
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

router.post("/tickets/:id/transfer-offers/:offerId/respond", requireAuth, requirePermission("tickets.transfer"), async (req, res) => {
  const parsed = z.object({ decision: z.enum(["accept", "reject"]) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Выберите принять или отклонить предложение" });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const offerResult = await client.query(
      `SELECT o.*,t.status AS ticket_status,t.assignee_id,t.number,t.title,t.object_id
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

    if (parsed.data.decision === "accept") {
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

export default router;
