CREATE TABLE IF NOT EXISTS organization_settings (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  modules jsonb NOT NULL DEFAULT '{"maintenance":false,"procurement":true,"documents":true,"feedback":true,"reports":false,"calendar":true}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
