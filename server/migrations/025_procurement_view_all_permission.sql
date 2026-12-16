-- Split organization-wide procurement visibility from basic access to procurement.
-- Missing keys inherit previous role behavior; explicit true/false values are preserved.
UPDATE role_permissions
SET permissions = permissions || jsonb_build_object('procurement.view_all', role IN ('manager','dispatcher')),
    updated_at = now()
WHERE role IN ('manager','dispatcher','employee')
  AND NOT (permissions ? 'procurement.view_all');

UPDATE memberships
SET permissions = permissions || jsonb_build_object('procurement.view_all', role IN ('manager','dispatcher'))
WHERE role IN ('manager','dispatcher','employee')
  AND NOT (permissions ? 'procurement.view_all');

UPDATE invitations
SET permissions = permissions || jsonb_build_object('procurement.view_all', role IN ('manager','dispatcher'))
WHERE role IN ('manager','dispatcher','employee')
  AND NOT (permissions ? 'procurement.view_all');
