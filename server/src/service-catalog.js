import { Router } from "express";
import { z } from "zod";
import { pool, query } from "./db.js";
import { requireAuth, requirePermission } from "./auth.js";

const router = Router();
const colorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const directionInput = z.object({
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(500).optional().default(""),
  color: colorSchema.optional().default("#64748b"),
  sortOrder: z.number().int().min(0).max(10000).optional().default(0)
}).strict();
const typeInput = z.object({
  directionId: z.string().uuid(),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(1000).optional().default(""),
  requiresObject: z.boolean().optional().default(false),
  requiresLocation: z.boolean().optional().default(false),
  defaultTeamId: z.string().uuid().nullable().optional().default(null),
  folderIds: z.array(z.string().uuid()).max(100).optional().default([]).superRefine((ids, context) => {
    if (ids && new Set(ids).size !== ids.length) context.addIssue({ code: "custom", message: "Подразделения не должны повторяться" });
  }),
  sortOrder: z.number().int().min(0).max(10000).optional().default(0)
}).strict();

async function validateFolders(db, organizationId, folderIds) {
  if (!folderIds.length) return true;
  const result = await db.query(
    "SELECT id FROM organization_folders WHERE organization_id=$1 AND is_active=true AND id=ANY($2::uuid[])",
    [organizationId, folderIds]
  );
  return result.rowCount === folderIds.length;
}

router.get("/services/teams", requireAuth, requirePermission("services.manage"), async (req, res) => {
  const result = await query(
    `SELECT id,name FROM staff_teams
     WHERE organization_id=$1 AND is_active=true
     ORDER BY lower(name)`,
    [req.user.organization_id]
  );
  res.json({ items: result.rows });
});

router.get("/services/catalog", requireAuth, async (req, res) => {
  const includeInactive = req.query.includeInactive === "1" &&
    (req.user.role === "admin" || req.user.permissions?.["services.manage"] === true);
  const result = await query(
    `SELECT d.id,d.name,d.description,d.color,d.sort_order,d.is_active,
       COALESCE(jsonb_agg(jsonb_build_object(
         'id',t.id,'directionId',t.direction_id,'name',t.name,'description',t.description,
         'requiresObject',t.requires_object,'requiresLocation',t.requires_location,
         'defaultTeamId',t.default_team_id,'sortOrder',t.sort_order,'isActive',t.is_active,
         'folders',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',f.id,'name',f.name,'isActive',f.is_active) ORDER BY lower(f.name))
           FROM service_request_type_folders tf JOIN organization_folders f ON f.id=tf.folder_id AND f.organization_id=tf.organization_id
           WHERE tf.request_type_id=t.id AND tf.organization_id=t.organization_id),'[]'::jsonb)
       ) ORDER BY t.sort_order,lower(t.name)) FILTER (WHERE t.id IS NOT NULL AND ($2::boolean OR t.is_active)), '[]'::jsonb) AS request_types
     FROM service_directions d
     LEFT JOIN service_request_types t ON t.direction_id=d.id AND t.organization_id=d.organization_id
     WHERE d.organization_id=$1 AND ($2::boolean OR d.is_active)
     GROUP BY d.id
     ORDER BY d.sort_order,lower(d.name)`,
    [req.user.organization_id, includeInactive]
  );
  res.json({ items: result.rows });
});

router.post("/services/directions", requireAuth, requirePermission("services.manage"), async (req, res) => {
  const parsed = directionInput.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Проверьте название и параметры направления" });
  try {
    const { name, description, color, sortOrder } = parsed.data;
    const result = await query(
      `INSERT INTO service_directions(organization_id,name,description,color,sort_order,created_by)
       VALUES($1,$2,$3,$4,$5,$6) RETURNING id,name,description,color,sort_order,is_active`,
      [req.user.organization_id,name,description,color,sortOrder,req.user.id]
    );
    res.status(201).json(result.rows[0]);
  } catch (error) {
    if (error.code === "23505") return res.status(409).json({ error: "Такое направление уже существует" });
    throw error;
  }
});

router.patch("/services/directions/:id", requireAuth, requirePermission("services.manage"), async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  const parsed = z.object({
    name: z.string().trim().min(2).max(100).optional(),
    description: z.string().trim().max(500).optional(),
    color: colorSchema.optional(),
    sortOrder: z.number().int().min(0).max(10000).optional(),
    isActive: z.boolean().optional()
  }).strict().safeParse(req.body);
  if (!id.success || !parsed.success || !Object.keys(parsed.data || {}).length)
    return res.status(400).json({ error: "Проверьте параметры направления" });
  try {
    const v = parsed.data;
    const result = await query(
      `UPDATE service_directions SET name=COALESCE($3,name),description=COALESCE($4,description),
       color=COALESCE($5,color),sort_order=COALESCE($6,sort_order),is_active=COALESCE($7,is_active),updated_at=now()
       WHERE id=$1 AND organization_id=$2
       RETURNING id,name,description,color,sort_order,is_active`,
      [id.data,req.user.organization_id,v.name ?? null,v.description ?? null,v.color ?? null,v.sortOrder ?? null,v.isActive ?? null]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Направление не найдено" });
    res.json(result.rows[0]);
  } catch (error) {
    if (error.code === "23505") return res.status(409).json({ error: "Такое направление уже существует" });
    throw error;
  }
});

router.post("/services/request-types", requireAuth, requirePermission("services.manage"), async (req, res) => {
  const parsed = typeInput.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Проверьте параметры вида обращения" });
  const v = parsed.data;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const direction = await client.query(
      "SELECT id FROM service_directions WHERE id=$1 AND organization_id=$2 AND is_active=true",
      [v.directionId,req.user.organization_id]
    );
    if (!direction.rowCount) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Выберите активное направление своей организации" });
    }
    if (!await validateFolders(client, req.user.organization_id, v.folderIds)) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Выберите только активные подразделения своей организации" });
    }
    if (v.defaultTeamId) {
      const team = await client.query(
        "SELECT id FROM staff_teams WHERE id=$1 AND organization_id=$2 AND is_active=true",
        [v.defaultTeamId,req.user.organization_id]
      );
      if (!team.rowCount) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "Выберите активную бригаду своей организации" });
      }
    }
    const result = await client.query(
      `INSERT INTO service_request_types(organization_id,direction_id,name,description,requires_object,requires_location,default_team_id,sort_order,created_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING id,direction_id,name,description,requires_object,requires_location,default_team_id,sort_order,is_active`,
      [req.user.organization_id,v.directionId,v.name,v.description,v.requiresObject,v.requiresLocation,v.defaultTeamId,v.sortOrder,req.user.id]
    );
    if (v.folderIds.length) await client.query(
      `INSERT INTO service_request_type_folders(organization_id,request_type_id,folder_id,created_by)
       SELECT $1,$2,folder_id,$3 FROM unnest($4::uuid[]) AS folder_id`,
      [req.user.organization_id,result.rows[0].id,req.user.id,v.folderIds]
    );
    await client.query("COMMIT");
    res.status(201).json(result.rows[0]);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error.code === "23505") return res.status(409).json({ error: "Такой вид обращения уже есть в этом направлении" });
    throw error;
  } finally {
    client.release();
  }
});

router.patch("/services/request-types/:id", requireAuth, requirePermission("services.manage"), async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  const parsed = z.object({
    directionId: z.string().uuid().optional(),
    name: z.string().trim().min(2).max(120).optional(),
    description: z.string().trim().max(1000).optional(),
    requiresObject: z.boolean().optional(),
    requiresLocation: z.boolean().optional(),
    defaultTeamId: z.string().uuid().nullable().optional(),
    folderIds: z.array(z.string().uuid()).max(100).optional().superRefine((ids, context) => {
      if (ids && new Set(ids).size !== ids.length) context.addIssue({ code: "custom", message: "Подразделения не должны повторяться" });
    }),
    sortOrder: z.number().int().min(0).max(10000).optional(),
    isActive: z.boolean().optional()
  }).strict().safeParse(req.body);
  if (!id.success || !parsed.success || !Object.keys(parsed.data || {}).length)
    return res.status(400).json({ error: "Проверьте параметры вида обращения" });
  const v = parsed.data;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (v.directionId) {
      const direction = await client.query(
        "SELECT id FROM service_directions WHERE id=$1 AND organization_id=$2",
        [v.directionId,req.user.organization_id]
      );
      if (!direction.rowCount) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "Направление не найдено в этой организации" });
      }
    }
    if (v.defaultTeamId) {
      const team = await client.query(
        "SELECT id FROM staff_teams WHERE id=$1 AND organization_id=$2 AND is_active=true",
        [v.defaultTeamId,req.user.organization_id]
      );
      if (!team.rowCount) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "Бригада не найдена или архивирована" });
      }
    }
    if (v.folderIds !== undefined && !await validateFolders(client, req.user.organization_id, v.folderIds)) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Выберите только активные подразделения своей организации" });
    }
    const result = await client.query(
      `UPDATE service_request_types SET direction_id=COALESCE($3,direction_id),name=COALESCE($4,name),
       description=COALESCE($5,description),requires_object=COALESCE($6,requires_object),
       requires_location=COALESCE($7,requires_location),default_team_id=CASE WHEN $8::boolean THEN $9::uuid ELSE default_team_id END,
       sort_order=COALESCE($10,sort_order),is_active=COALESCE($11,is_active),updated_at=now()
       WHERE id=$1 AND organization_id=$2
       RETURNING id,direction_id,name,description,requires_object,requires_location,default_team_id,sort_order,is_active`,
      [id.data,req.user.organization_id,v.directionId ?? null,v.name ?? null,v.description ?? null,
       v.requiresObject ?? null,v.requiresLocation ?? null,Object.hasOwn(v,"defaultTeamId"),v.defaultTeamId ?? null,
       v.sortOrder ?? null,v.isActive ?? null]
    );
    if (!result.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Вид обращения не найден" });
    }
    if (v.folderIds !== undefined) {
      await client.query("DELETE FROM service_request_type_folders WHERE organization_id=$1 AND request_type_id=$2",
        [req.user.organization_id,id.data]);
      if (v.folderIds.length) await client.query(
        `INSERT INTO service_request_type_folders(organization_id,request_type_id,folder_id,created_by)
         SELECT $1,$2,folder_id,$3 FROM unnest($4::uuid[]) AS folder_id`,
        [req.user.organization_id,id.data,req.user.id,v.folderIds]
      );
    }
    await client.query("COMMIT");
    res.json(result.rows[0]);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error.code === "23505") return res.status(409).json({ error: "Такой вид обращения уже есть в этом направлении" });
    throw error;
  } finally {
    client.release();
  }
});

export default router;
