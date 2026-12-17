import { Router } from "express";
import { z } from "zod";
import { pool, query } from "./db.js";
import { requireAuth } from "./auth.js";

const router = Router();

function canManageTeams(user) {
  return user?.role === "admin" || user?.permissions?.["team.teams.manage"] === true;
}

function canViewTeams(user) {
  return canManageTeams(user) || user?.permissions?.["users.view"] === true;
}

const memberIdsSchema = z.array(z.string().uuid()).max(100).superRefine((ids, context) => {
  if (new Set(ids).size !== ids.length) {
    context.addIssue({ code: "custom", message: "В списке участников есть повторения" });
  }
});

async function validateTeamMembers(db, organizationId, memberIds) {
  if (!memberIds.length) return true;
  const result = await db.query(
    `SELECT m.user_id
     FROM memberships m
     JOIN users u ON u.id=m.user_id AND u.is_active=true
     WHERE m.organization_id=$1 AND m.is_active=true AND m.user_id=ANY($2::uuid[])`,
    [organizationId, memberIds]
  );
  return result.rowCount === memberIds.length;
}

async function readTeam(db, organizationId, teamId) {
  const result = await db.query(
    `SELECT t.id,t.name,t.description,t.is_active,t.created_at,t.updated_at,
       creator.full_name AS created_by_name,
       COALESCE(
         jsonb_agg(jsonb_build_object('id',u.id,'fullName',u.full_name) ORDER BY u.full_name)
           FILTER (WHERE tm.removed_at IS NULL AND u.id IS NOT NULL AND u.is_active=true AND m.is_active=true),
         '[]'::jsonb
       ) AS members,
       COALESCE(
         jsonb_agg(jsonb_build_object(
           'id',u.id,'fullName',u.full_name,'addedAt',tm.added_at,'removedAt',tm.removed_at,
           'addedByName',added_by.full_name,'removedByName',removed_by.full_name
         ) ORDER BY tm.added_at DESC)
           FILTER (WHERE tm.removed_at IS NOT NULL AND u.id IS NOT NULL),
         '[]'::jsonb
       ) AS history
     FROM staff_teams t
     LEFT JOIN users creator ON creator.id=t.created_by
     LEFT JOIN staff_team_members tm ON tm.team_id=t.id AND tm.organization_id=t.organization_id
     LEFT JOIN memberships m ON m.organization_id=tm.organization_id AND m.user_id=tm.user_id
     LEFT JOIN users u ON u.id=tm.user_id
     LEFT JOIN users added_by ON added_by.id=tm.added_by
     LEFT JOIN users removed_by ON removed_by.id=tm.removed_by
     WHERE t.organization_id=$1 AND t.id=$2
     GROUP BY t.id,creator.full_name`,
    [organizationId, teamId]
  );
  return result.rows[0] || null;
}

router.get("/team/teams", requireAuth, async (req, res) => {
  if (!canViewTeams(req.user)) {
    return res.status(403).json({ error: "Нет права просматривать составы бригад" });
  }
  const includeInactive = req.query.includeInactive === "1";
  if (includeInactive && !canManageTeams(req.user)) {
    return res.status(403).json({ error: "Нет права просматривать архивные бригады" });
  }
  const result = await query(
    `SELECT t.id,t.name,t.description,t.is_active,t.created_at,t.updated_at,
       creator.full_name AS created_by_name,
       COALESCE(
         jsonb_agg(jsonb_build_object('id',u.id,'fullName',u.full_name) ORDER BY u.full_name)
           FILTER (WHERE tm.removed_at IS NULL AND u.id IS NOT NULL AND u.is_active=true AND m.is_active=true),
         '[]'::jsonb
       ) AS members,
       COALESCE(
         jsonb_agg(jsonb_build_object(
           'id',u.id,'fullName',u.full_name,'addedAt',tm.added_at,'removedAt',tm.removed_at,
           'addedByName',added_by.full_name,'removedByName',removed_by.full_name
         ) ORDER BY tm.added_at DESC)
           FILTER (WHERE tm.removed_at IS NOT NULL AND u.id IS NOT NULL),
         '[]'::jsonb
       ) AS history
     FROM staff_teams t
     LEFT JOIN users creator ON creator.id=t.created_by
     LEFT JOIN staff_team_members tm ON tm.team_id=t.id AND tm.organization_id=t.organization_id
     LEFT JOIN memberships m ON m.organization_id=tm.organization_id AND m.user_id=tm.user_id
     LEFT JOIN users u ON u.id=tm.user_id
     LEFT JOIN users added_by ON added_by.id=tm.added_by
     LEFT JOIN users removed_by ON removed_by.id=tm.removed_by
     WHERE t.organization_id=$1 AND ($2::boolean OR t.is_active=true)
     GROUP BY t.id,creator.full_name
     ORDER BY t.is_active DESC,lower(t.name)`,
    [req.user.organization_id, includeInactive]
  );
  res.json({ items: result.rows });
});

router.post("/team/teams", requireAuth, async (req, res) => {
  if (!canManageTeams(req.user)) {
    return res.status(403).json({ error: "Нет права управлять бригадами" });
  }
  const parsed = z.object({
    name: z.string().trim().min(2).max(100),
    description: z.string().trim().max(500).optional().default(""),
    memberIds: memberIdsSchema.optional().default([])
  }).strict().safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Укажите название бригады и проверьте список участников" });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const validMembers = await validateTeamMembers(client, req.user.organization_id, parsed.data.memberIds);
    if (!validMembers) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "В бригаду можно добавить только активных сотрудников своей организации" });
    }
    const inserted = await client.query(
      `INSERT INTO staff_teams(organization_id,name,description,created_by)
       VALUES($1,$2,$3,$4) RETURNING id`,
      [req.user.organization_id, parsed.data.name, parsed.data.description, req.user.id]
    );
    if (parsed.data.memberIds.length) {
      await client.query(
        `INSERT INTO staff_team_members(team_id,organization_id,user_id,added_by)
         SELECT $1,$2,member_id,$3 FROM unnest($4::uuid[]) AS member_id`,
        [inserted.rows[0].id, req.user.organization_id, req.user.id, parsed.data.memberIds]
      );
    }
    const team = await readTeam(client, req.user.organization_id, inserted.rows[0].id);
    await client.query("COMMIT");
    res.status(201).json(team);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error.code === "23505") {
      return res.status(409).json({ error: "Бригада с таким названием уже существует" });
    }
    throw error;
  } finally {
    client.release();
  }
});

router.patch("/team/teams/:id", requireAuth, async (req, res) => {
  if (!canManageTeams(req.user)) {
    return res.status(403).json({ error: "Нет права управлять бригадами" });
  }
  const parsed = z.object({
    name: z.string().trim().min(2).max(100).optional(),
    description: z.string().trim().max(500).optional(),
    memberIds: memberIdsSchema.optional(),
    isActive: z.boolean().optional()
  }).strict().refine(value => Object.keys(value).length > 0).safeParse(req.body);
  const teamId = z.string().uuid().safeParse(req.params.id);
  if (!parsed.success || !teamId.success) {
    return res.status(400).json({ error: "Проверьте данные бригады" });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const current = await client.query(
      "SELECT id FROM staff_teams WHERE id=$1 AND organization_id=$2 FOR UPDATE",
      [teamId.data, req.user.organization_id]
    );
    if (!current.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Бригада не найдена" });
    }
    if (parsed.data.memberIds) {
      const validMembers = await validateTeamMembers(client, req.user.organization_id, parsed.data.memberIds);
      if (!validMembers) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "В бригаду можно добавить только активных сотрудников своей организации" });
      }
      await client.query(
        `UPDATE staff_team_members
         SET removed_at=now(),removed_by=$3
         WHERE team_id=$1 AND organization_id=$2 AND removed_at IS NULL
           AND NOT (user_id=ANY($4::uuid[]))`,
        [teamId.data, req.user.organization_id, req.user.id, parsed.data.memberIds]
      );
      if (parsed.data.memberIds.length) {
        await client.query(
          `INSERT INTO staff_team_members(team_id,organization_id,user_id,added_by)
           SELECT $1,$2,member_id,$3 FROM unnest($4::uuid[]) AS member_id
           WHERE NOT EXISTS (
             SELECT 1 FROM staff_team_members existing
             WHERE existing.team_id=$1 AND existing.organization_id=$2
               AND existing.user_id=member_id AND existing.removed_at IS NULL
           )
           ON CONFLICT(team_id,user_id) DO UPDATE
             SET added_by=EXCLUDED.added_by,added_at=now(),removed_at=NULL,removed_by=NULL`,
          [teamId.data, req.user.organization_id, req.user.id, parsed.data.memberIds]
        );
      }
    }
    await client.query(
      `UPDATE staff_teams SET
         name=COALESCE($3,name),
         description=COALESCE($4,description),
         is_active=COALESCE($5,is_active),
         updated_at=now()
       WHERE id=$1 AND organization_id=$2`,
      [teamId.data, req.user.organization_id, parsed.data.name ?? null,
       parsed.data.description ?? null, parsed.data.isActive ?? null]
    );
    const team = await readTeam(client, req.user.organization_id, teamId.data);
    await client.query("COMMIT");
    res.json(team);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error.code === "23505") {
      return res.status(409).json({ error: "Бригада с таким названием уже существует" });
    }
    throw error;
  } finally {
    client.release();
  }
});

router.delete("/team/teams/:id", requireAuth, async (req, res) => {
  if (!canManageTeams(req.user)) {
    return res.status(403).json({ error: "Нет права управлять бригадами" });
  }
  const teamId = z.string().uuid().safeParse(req.params.id);
  if (!teamId.success) return res.status(400).json({ error: "Некорректный идентификатор бригады" });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `UPDATE staff_teams SET is_active=false,updated_at=now()
       WHERE id=$1 AND organization_id=$2 AND is_active=true
       RETURNING id,is_active`,
      [teamId.data, req.user.organization_id]
    );
    if (!result.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Активная бригада не найдена" });
    }
    await client.query(
      `UPDATE staff_team_members SET removed_at=now(),removed_by=$3
       WHERE team_id=$1 AND organization_id=$2 AND removed_at IS NULL`,
      [teamId.data, req.user.organization_id, req.user.id]
    );
    await client.query("COMMIT");
    res.json({ id: result.rows[0].id, isActive: result.rows[0].is_active });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
});

export default router;
