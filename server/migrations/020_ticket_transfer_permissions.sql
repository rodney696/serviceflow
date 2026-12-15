UPDATE role_permissions
SET permissions = permissions || '{"tickets.transfer":true}'::jsonb,
    updated_at = now()
WHERE role IN ('employee','dispatcher','manager');

UPDATE memberships
SET permissions = permissions || '{"tickets.transfer":true}'::jsonb
WHERE role IN ('employee','dispatcher','manager')
  AND permissions_customized = false;
