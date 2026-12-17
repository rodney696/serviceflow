import { Router } from "express";
import { z } from "zod";
import { pool, query } from "./db.js";
import { requireAuth } from "./auth.js";

const router = Router();
const memberIdsSchema = z.array(z.string().uuid()).max(200).superRefine((ids, context) => {
  if (new Set(ids).size !== ids.length) context.addIssue({ code: "custom", message: "В списке участников есть повторения" });
});

function canManageFolders(user) {
  return user?.role === "admin" || user?.permissions?.["organization.folders.manage"] === true;
}

async function lockFolderTree(db, organizationId) {
  // Serialize hierarchy writes so concurrent moves/creates/archives cannot
  // create cycles or attach active folders beneath an archived parent.
  await db.query("SELECT pg_advisory_xact_lock(hashtext($1), 52017)", [organizationId]);
}

async function validateMembers(db, organizationId, memberIds) {
  if (!memberIds.length) return true;
  const result = await db.query(
    `SELECT m.user_id FROM memberships m
     JOIN users u ON u.id=m.user_id AND u.is_active=true
     WHERE m.organization_id=$1 AND m.is_active=true AND u.is_active=true AND m.user_id=ANY($2::uuid[])`,
    [organizationId, memberIds]
  );
  return result.rowCount === memberIds.length;
}

async function readFolder(db, organizationId, folderId) {
  const result = await db.query(
    `SELECT f.id,f.parent_id,f.name,f.description,f.manager_id,f.sort_order,f.is_active,
       f.created_at,f.updated_at,manager.full_name AS manager_name,
       COALESCE(jsonb_agg(jsonb_build_object('id',u.id,'fullName',u.full_name) ORDER BY u.full_name)
         FILTER (WHERE u.id IS NOT NULL),'[]'::jsonb) AS members
     FROM organization_folders f
     LEFT JOIN users manager ON manager.id=f.manager_id
     LEFT JOIN organization_folder_members fm ON fm.folder_id=f.id AND fm.organization_id=f.organization_id
     LEFT JOIN memberships m ON m.organization_id=fm.organization_id AND m.user_id=fm.user_id AND m.is_active=true 
     LEFT JOIN users u ON u.id=fm.user_id AND u.is_active=true AND m.user_id IS NOT NULL
     WHERE f.organization_id=$1 AND f.id=$2
     GROUP BY f.id,manager.full_name`,
    [organizationId, folderId]
  );
  return result.rows[0] || null;
}

router.get("/organization/folders", requireAuth, async (req, res) => {
  const includeInactive = req.query.includeInactive === "1" && canManageFolders(req.user);
  const result = await query(
    `SELECT f.id,f.parent_id,f.name,f.description,f.manager_id,f.sort_order,f.is_active,
       f.created_at,f.updated_at,manager.full_name AS manager_name,
       COALESCE(jsonb_agg(jsonb_build_object('id',u.id,'fullName',u.full_name) ORDER BY u.full_name)
         FILTER (WHERE u.id IS NOT NULL),'[]'::jsonb) AS members
     FROM organization_folders f
     LEFT JOIN users manager ON manager.id=f.manager_id
     LEFT JOIN organization_folder_members fm ON fm.folder_id=f.id AND fm.organization_id=f.organization_id
     LEFT JOIN memberships m ON m.organization_id=fm.organization_id AND m.user_id=fm.user_id AND m.is_active=true 
     LEFT JOIN users u ON u.id=fm.user_id AND u.is_active=true AND m.user_id IS NOT NULL
     WHERE f.organization_id=$1 AND ($2::boolean OR f.is_active=true)
     GROUP BY f.id,manager.full_name
     ORDER BY f.sort_order,lower(f.name)`,
    [req.user.organization_id, includeInactive]
  );
  res.json({ items: result.rows.map(row => ({
    ...row, parentId: row.parent_id, managerId: row.manager_id, sortOrder: row.sort_order,
    isActive: row.is_active, managerName: row.manager_name,
    parent_id: undefined, manager_id: undefined, sort_order: undefined,
    is_active: undefined, manager_name: undefined
  })) });
});

router.post("/organization/folders", requireAuth, async (req, res) => {
  if (!canManageFolders(req.user)) return res.status(403).json({ error: "Нет права управлять подразделениями" });
  const parsed = z.object({
    name: z.string().trim().min(2).max(100),
    description: z.string().trim().max(500).optional().default(""),
    parentId: z.string().uuid().nullable().optional().default(null),
    managerId: z.string().uuid().nullable().optional().default(null),
    memberIds: memberIdsSchema.optional().default([]),
    sortOrder: z.number().int().min(0).max(10000).optional().default(0)
  }).strict().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Проверьте название, родительскую папку и участников" });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockFolderTree(client, req.user.organization_id);
    const v = parsed.data;
    if (v.parentId) {
      const parent = await client.query("SELECT id FROM organization_folders WHERE id=$1 AND organization_id=$2 AND is_active=true", [v.parentId, req.user.organization_id]);
      if (!parent.rowCount) { await client.query("ROLLBACK"); return res.status(400).json({ error: "Родительская папка не найдена или архивирована" }); }
    }
    if (!await validateMembers(client, req.user.organization_id, v.memberIds)) {
      await client.query("ROLLBACK"); return res.status(400).json({ error: "Можно добавить только активных сотрудников своей организации" });
    }
    if (v.managerId && !v.memberIds.includes(v.managerId)) {
      await client.query("ROLLBACK"); return res.status(400).json({ error: "Руководитель должен быть участником подразделения" });
    }
    const inserted = await client.query(
      `INSERT INTO organization_folders(organization_id,parent_id,name,description,manager_id,sort_order,created_by)
       VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [req.user.organization_id,v.parentId,v.name,v.description,v.managerId,v.sortOrder,req.user.id]
    );
    if (v.memberIds.length) await client.query(
      `INSERT INTO organization_folder_members(organization_id,folder_id,user_id,added_by)
       SELECT $1,$2,member_id,$3 FROM unnest($4::uuid[]) AS member_id`,
      [req.user.organization_id,inserted.rows[0].id,req.user.id,v.memberIds]
    );
    const folder = await readFolder(client, req.user.organization_id, inserted.rows[0].id);
    await client.query("COMMIT");
    res.status(201).json(folder);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error.code === "23505") return res.status(409).json({ error: "Папка с таким названием уже существует на этом уровне" });
    throw error;
  } finally { client.release(); }
});

router.patch("/organization/folders/:id", requireAuth, async (req, res) => {
  if (!canManageFolders(req.user)) return res.status(403).json({ error: "Нет права управлять подразделениями" });
  const parsed = z.object({
    name: z.string().trim().min(2).max(100).optional(),
    description: z.string().trim().max(500).optional(),
    parentId: z.string().uuid().nullable().optional(),
    managerId: z.string().uuid().nullable().optional(),
    memberIds: memberIdsSchema.optional(),
    sortOrder: z.number().int().min(0).max(10000).optional(),
    isActive: z.boolean().optional()
  }).strict().refine(v => Object.keys(v).length > 0).safeParse(req.body);
  const folderId = z.string().uuid().safeParse(req.params.id);
  if (!parsed.success || !folderId.success) return res.status(400).json({ error: "Проверьте данные подразделения" });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockFolderTree(client, req.user.organization_id);
    const current = await client.query("SELECT id,parent_id FROM organization_folders WHERE id=$1 AND organization_id=$2 FOR UPDATE", [folderId.data, req.user.organization_id]);
    if (!current.rowCount) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Папка не найдена" }); }
    const v = parsed.data;
    if (v.parentId !== undefined) {
      if (v.parentId === folderId.data) { await client.query("ROLLBACK"); return res.status(400).json({ error: "Папку нельзя вложить в саму себя" }); }
      if (v.parentId) {
        const parent = await client.query(
          `WITH RECURSIVE descendants(id) AS (
             SELECT id FROM organization_folders WHERE id=$1 AND organization_id=$2
             UNION ALL SELECT f.id FROM organization_folders f JOIN descendants d ON f.parent_id=d.id WHERE f.organization_id=$2
           ) SELECT 1 FROM organization_folders WHERE id=$3 AND organization_id=$2 AND is_active=true
             AND id NOT IN (SELECT id FROM descendants)`,
          [folderId.data,req.user.organization_id,v.parentId]
        );
        if (!parent.rowCount) { await client.query("ROLLBACK"); return res.status(400).json({ error: "Нельзя выбрать эту родительскую папку" }); }
      }
    }
    if (v.memberIds && !await validateMembers(client, req.user.organization_id, v.memberIds)) {
      await client.query("ROLLBACK"); return res.status(400).json({ error: "Можно добавить только активных сотрудников своей организации" });
    }
    const nextMembers = v.memberIds ?? (await client.query(
      "SELECT user_id FROM organization_folder_members WHERE organization_id=$1 AND folder_id=$2",
      [req.user.organization_id,folderId.data]
    )).rows.map(r => r.user_id);
    const nextManager = v.managerId !== undefined ? v.managerId : (await client.query(
      "SELECT manager_id FROM organization_folders WHERE id=$1 AND organization_id=$2",
      [folderId.data,req.user.organization_id]
    )).rows[0].manager_id;
    if (nextManager && !nextMembers.includes(nextManager)) {
      await client.query("ROLLBACK"); return res.status(400).json({ error: "Руководитель должен быть участником подразделения" });
    }
    await client.query(
      `UPDATE organization_folders SET name=COALESCE($3,name),description=COALESCE($4,description),
       parent_id=CASE WHEN $5::boolean THEN $6::uuid ELSE parent_id END,
       manager_id=CASE WHEN $7::boolean THEN $8::uuid ELSE manager_id END,
       sort_order=COALESCE($9,sort_order),is_active=COALESCE($10,is_active),updated_at=now()
       WHERE id=$1 AND organization_id=$2`,
      [folderId.data,req.user.organization_id,v.name??null,v.description??null,
       v.parentId!==undefined,v.parentId??null,v.managerId!==undefined,v.managerId??null,
       v.sortOrder??null,v.isActive??null]
    );
    if (v.memberIds) {
      await client.query("DELETE FROM organization_folder_members WHERE organization_id=$1 AND folder_id=$2", [req.user.organization_id,folderId.data]);
      if (v.memberIds.length) await client.query(
        `INSERT INTO organization_folder_members(organization_id,folder_id,user_id,added_by)
         SELECT $1,$2,member_id,$3 FROM unnest($4::uuid[]) AS member_id`,
        [req.user.organization_id,folderId.data,req.user.id,v.memberIds]
      );
    }
    const folder = await readFolder(client,req.user.organization_id,folderId.data);
    await client.query("COMMIT");
    res.json(folder);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error.code === "23505") return res.status(409).json({ error: "Папка с таким названием уже существует на этом уровне" });
    throw error;
  } finally { client.release(); }
});

router.delete("/organization/folders/:id", requireAuth, async (req, res) => {
  if (!canManageFolders(req.user)) return res.status(403).json({ error: "Нет права архивировать подразделения" });
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) return res.status(400).json({ error: "Некорректный идентификатор папки" });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockFolderTree(client, req.user.organization_id);
    const children = await client.query(
      "SELECT 1 FROM organization_folders WHERE organization_id=$1 AND parent_id=$2 AND is_active=true LIMIT 1",
      [req.user.organization_id,id.data]
    );
    if (children.rowCount) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Сначала переместите или архивируйте вложенные папки" });
    }
    const result = await client.query(
      "UPDATE organization_folders SET is_active=false,updated_at=now() WHERE id=$1 AND organization_id=$2 AND is_active=true RETURNING id",
      [id.data,req.user.organization_id]
    );
    if (!result.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Активная папка не найдена" });
    }
    await client.query("COMMIT");
    res.json({ id: id.data, isActive: false });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
});

export default router;
