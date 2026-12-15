-- Split organization-wide ticket visibility from basic access to tickets.
-- Missing keys inherit the previous role behavior; explicit values are preserved.
UPDATE role_permissions
SET permissions = permissions || jsonb_build_object('tickets.view_all', role IN ('manager','dispatcher')),
    updated_at = now()
WHERE role IN ('manager','dispatcher','employee')
  AND NOT (permissions ? 'tickets.view_all');

UPDATE memberships
SET permissions = permissions || jsonb_build_object('tickets.view_all', role IN ('manager','dispatcher'))
WHERE role IN ('manager','dispatcher','employee')
  AND NOT (permissions ? 'tickets.view_all');

UPDATE invitations
SET permissions = permissions || jsonb_build_object('tickets.view_all', role IN ('manager','dispatcher'))
WHERE role IN ('manager','dispatcher','employee')
  AND NOT (permissions ? 'tickets.view_all');
