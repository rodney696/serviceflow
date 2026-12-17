CREATE TABLE IF NOT EXISTS organization_folders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  parent_id uuid,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 100),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 500),
  manager_id uuid REFERENCES users(id) ON DELETE SET NULL,
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, organization_id),
  FOREIGN KEY (parent_id, organization_id)
    REFERENCES organization_folders(id, organization_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS organization_folders_sibling_name_uidx
  ON organization_folders (
    organization_id,
    COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid),
    lower(name)
  );

CREATE INDEX IF NOT EXISTS organization_folders_tree_idx
  ON organization_folders (organization_id, parent_id, is_active, sort_order, lower(name));

CREATE TABLE IF NOT EXISTS organization_folder_members (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  folder_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_by uuid REFERENCES users(id) ON DELETE SET NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (folder_id, user_id),
  FOREIGN KEY (folder_id, organization_id)
    REFERENCES organization_folders(id, organization_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS organization_folder_members_user_idx
  ON organization_folder_members (organization_id, user_id);
