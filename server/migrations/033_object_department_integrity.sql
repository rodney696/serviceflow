ALTER TABLE objects
  ADD CONSTRAINT objects_department_requires_customer
  CHECK (department_id IS NULL OR customer_id IS NOT NULL);

ALTER TABLE objects
  ADD CONSTRAINT objects_department_customer_fk
  FOREIGN KEY (organization_id, customer_id, department_id)
  REFERENCES customer_departments (organization_id, customer_id, id)
  ON DELETE SET NULL (department_id);
