ALTER TABLE memberships
  ADD COLUMN IF NOT EXISTS permissions_customized boolean NOT NULL DEFAULT false;

ALTER TABLE invitations
  ADD COLUMN IF NOT EXISTS permissions_customized boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS role_permissions (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('manager','dispatcher','employee')),
  permissions jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id,role)
);

INSERT INTO role_permissions(organization_id,role,permissions)
SELECT id,'employee','{"tickets.view":true,"objects.view":true,"objects.comment":true,"documents.view":true,"documents.upload":true,"tickets.comment":true,"tickets.claim":true,"procurement.view":true,"procurement.create":true,"maintenance.view":true,"maintenance.complete":true}'::jsonb
FROM organizations ON CONFLICT(organization_id,role) DO NOTHING;

INSERT INTO role_permissions(organization_id,role,permissions)
SELECT id,'dispatcher','{"tickets.view":true,"tickets.create":true,"tickets.edit":true,"tickets.assign":true,"tickets.comment":true,"objects.view":true,"objects.comment":true,"documents.view":true,"objects.create":true,"users.view":true,"procurement.view":true,"procurement.review":true,"procurement.receive":true,"maintenance.view":true,"maintenance.manage":true,"maintenance.complete":true}'::jsonb
FROM organizations ON CONFLICT(organization_id,role) DO NOTHING;

INSERT INTO role_permissions(organization_id,role,permissions)
SELECT id,'manager','{"tickets.view":true,"tickets.create":true,"tickets.edit":true,"tickets.assign":true,"tickets.comment":true,"objects.view":true,"objects.comment":true,"documents.view":true,"documents.upload":true,"objects.create":true,"users.view":true,"users.invite":true,"procurement.view":true,"procurement.review":true,"procurement.receive":true,"maintenance.view":true,"maintenance.manage":true,"maintenance.complete":true}'::jsonb
FROM organizations ON CONFLICT(organization_id,role) DO NOTHING;

UPDATE memberships SET permissions='{"tickets.view":true,"objects.view":true,"objects.comment":true,"documents.view":true,"documents.upload":true,"tickets.comment":true,"tickets.claim":true,"procurement.view":true,"procurement.create":true,"maintenance.view":true,"maintenance.complete":true}'::jsonb
WHERE role='employee' AND permissions='{}'::jsonb;

UPDATE memberships SET permissions='{"tickets.view":true,"tickets.create":true,"tickets.edit":true,"tickets.assign":true,"tickets.comment":true,"objects.view":true,"objects.comment":true,"documents.view":true,"objects.create":true,"users.view":true,"procurement.view":true,"procurement.review":true,"procurement.receive":true,"maintenance.view":true,"maintenance.manage":true,"maintenance.complete":true}'::jsonb
WHERE role='dispatcher' AND permissions='{}'::jsonb;

UPDATE memberships SET permissions='{"tickets.view":true,"tickets.create":true,"tickets.edit":true,"tickets.assign":true,"tickets.comment":true,"objects.view":true,"objects.comment":true,"documents.view":true,"documents.upload":true,"objects.create":true,"users.view":true,"users.invite":true,"procurement.view":true,"procurement.review":true,"procurement.receive":true,"maintenance.view":true,"maintenance.manage":true,"maintenance.complete":true}'::jsonb
WHERE role='manager' AND permissions='{}'::jsonb;

UPDATE memberships SET permissions_customized=true
WHERE role='employee'
  AND permissions<>'{}'::jsonb
  AND permissions<>'{"tickets.view":true,"objects.view":true,"objects.comment":true,"documents.view":true,"documents.upload":true,"tickets.comment":true,"tickets.claim":true,"procurement.view":true,"procurement.create":true,"maintenance.view":true,"maintenance.complete":true}'::jsonb;

UPDATE memberships SET permissions_customized=true
WHERE role='dispatcher'
  AND permissions<>'{}'::jsonb
  AND permissions<>'{"tickets.view":true,"tickets.create":true,"tickets.edit":true,"tickets.assign":true,"tickets.comment":true,"objects.view":true,"objects.comment":true,"documents.view":true,"objects.create":true,"users.view":true,"procurement.view":true,"procurement.review":true,"procurement.receive":true,"maintenance.view":true,"maintenance.manage":true,"maintenance.complete":true}'::jsonb;

UPDATE memberships SET permissions_customized=true
WHERE role='manager'
  AND permissions<>'{}'::jsonb
  AND permissions<>'{"tickets.view":true,"tickets.create":true,"tickets.edit":true,"tickets.assign":true,"tickets.comment":true,"objects.view":true,"objects.comment":true,"documents.view":true,"documents.upload":true,"objects.create":true,"users.view":true,"users.invite":true,"procurement.view":true,"procurement.review":true,"procurement.receive":true,"maintenance.view":true,"maintenance.manage":true,"maintenance.complete":true}'::jsonb;
