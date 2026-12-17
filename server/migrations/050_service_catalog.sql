CREATE TABLE IF NOT EXISTS service_directions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 100),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 500),
  color text NOT NULL DEFAULT '#64748b' CHECK (color ~ '^#[0-9A-Fa-f]{6}$'),
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, organization_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS service_directions_org_name_uidx
  ON service_directions (organization_id, lower(name));
CREATE INDEX IF NOT EXISTS service_directions_order_idx
  ON service_directions (organization_id, is_active, sort_order, lower(name));

CREATE TABLE IF NOT EXISTS service_request_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  direction_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 120),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 1000),
  requires_object boolean NOT NULL DEFAULT false,
  requires_location boolean NOT NULL DEFAULT false,
  default_team_id uuid,
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (direction_id, organization_id)
    REFERENCES service_directions(id, organization_id) ON DELETE CASCADE,
  FOREIGN KEY (default_team_id, organization_id)
    REFERENCES staff_teams(id, organization_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS service_request_types_org_direction_name_uidx
  ON service_request_types (organization_id, direction_id, lower(name));
CREATE INDEX IF NOT EXISTS service_request_types_direction_idx
  ON service_request_types (organization_id, direction_id, is_active, sort_order, lower(name));
