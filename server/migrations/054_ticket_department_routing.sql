ALTER TABLE tickets
  ADD COLUMN IF NOT EXISTS service_request_type_id uuid,
  ADD COLUMN IF NOT EXISTS department_folder_id uuid;

CREATE UNIQUE INDEX IF NOT EXISTS tickets_id_org_uidx
  ON tickets (id, organization_id);

ALTER TABLE tickets
  ADD CONSTRAINT tickets_service_request_type_org_fk
    FOREIGN KEY (service_request_type_id, organization_id)
    REFERENCES service_request_types(id, organization_id) ON DELETE SET NULL (service_request_type_id),
  ADD CONSTRAINT tickets_department_folder_org_fk
    FOREIGN KEY (department_folder_id, organization_id)
    REFERENCES organization_folders(id, organization_id) ON DELETE SET NULL (department_folder_id);

CREATE INDEX IF NOT EXISTS tickets_department_queue_idx
  ON tickets (organization_id, department_folder_id, status, created_at DESC)
  WHERE department_folder_id IS NOT NULL;
