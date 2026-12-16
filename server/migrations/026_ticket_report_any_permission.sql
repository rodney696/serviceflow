-- Make report submission on another employee's ticket an explicit permission.
-- Missing keys preserve the previous role behavior; explicit values are not overwritten.
UPDATE role_permissions
SET permissions = permissions || jsonb_build_object('tickets.report_any', role IN ('manager','dispatcher')),
    updated_at = now()
WHERE role IN ('manager','dispatcher','employee')
  AND NOT (permissions ? 'tickets.report_any');

UPDATE memberships
SET permissions = permissions || jsonb_build_object('tickets.report_any', role IN ('manager','dispatcher'))
WHERE role IN ('manager','dispatcher','employee')
  AND NOT (permissions ? 'tickets.report_any');

UPDATE invitations
SET permissions = permissions || jsonb_build_object('tickets.report_any', role IN ('manager','dispatcher'))
WHERE role IN ('manager','dispatcher','employee')
  AND NOT (permissions ? 'tickets.report_any');
