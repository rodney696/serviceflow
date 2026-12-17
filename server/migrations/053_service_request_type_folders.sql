-- A request type can be handled by more than one organization department.
-- Keep the relationship separate from the service direction: departments are teams,
-- while directions and request types describe the service being requested.
CREATE UNIQUE INDEX IF NOT EXISTS service_request_types_id_org_uidx
  ON service_request_types (id, organization_id);

CREATE TABLE IF NOT EXISTS service_request_type_folders (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  request_type_id uuid NOT NULL,
  folder_id uuid NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (request_type_id, folder_id),
  FOREIGN KEY (request_type_id, organization_id)
    REFERENCES service_request_types(id, organization_id) ON DELETE CASCADE,
  FOREIGN KEY (folder_id, organization_id)
    REFERENCES organization_folders(id, organization_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS service_request_type_folders_folder_idx
  ON service_request_type_folders (organization_id, folder_id);
