ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'system';

UPDATE notifications
SET category = CASE
  WHEN entity_type='object' THEN 'object_updates'
  WHEN entity_type='maintenance_plan' THEN 'maintenance'
  WHEN entity_type='procurement' THEN 'procurement'
  WHEN entity_type='ticket' AND title='Назначена заявка' THEN 'ticket_assigned'
  WHEN entity_type='ticket' AND title='Изменён исполнитель заявки' THEN 'ticket_reassigned'
  WHEN entity_type='ticket' AND title='Новое сообщение по заявке' THEN 'ticket_comments'
  WHEN entity_type='ticket' AND title='Добавлен отчёт по заявке' THEN 'ticket_reports'
  WHEN entity_type='ticket' THEN 'ticket_status'
  ELSE 'system'
END;

CREATE TABLE IF NOT EXISTS push_delivery_queue (
  notification_id uuid PRIMARY KEY REFERENCES notifications(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  completed_at timestamptz,
  last_error text
);
CREATE INDEX IF NOT EXISTS push_delivery_queue_pending_idx ON push_delivery_queue(next_attempt_at,created_at) WHERE completed_at IS NULL;

CREATE TABLE IF NOT EXISTS push_notification_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  subscription_id uuid NOT NULL REFERENCES push_subscriptions(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed','cancelled')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  last_error text,
  UNIQUE(notification_id,subscription_id)
);
CREATE INDEX IF NOT EXISTS push_notification_deliveries_pending_idx ON push_notification_deliveries(notification_id,next_attempt_at) WHERE status='pending';

CREATE OR REPLACE FUNCTION serviceflow_set_notification_category()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.category IS NULL OR NEW.category='system' THEN
    NEW.category := CASE
      WHEN NEW.entity_type='object' THEN 'object_updates'
      WHEN NEW.entity_type='maintenance_plan' THEN 'maintenance'
      WHEN NEW.entity_type='procurement' THEN 'procurement'
      WHEN NEW.entity_type='ticket' AND NEW.title='Назначена заявка' THEN 'ticket_assigned'
      WHEN NEW.entity_type='ticket' AND NEW.title='Изменён исполнитель заявки' THEN 'ticket_reassigned'
      WHEN NEW.entity_type='ticket' AND NEW.title='Новое сообщение по заявке' THEN 'ticket_comments'
      WHEN NEW.entity_type='ticket' AND NEW.title='Добавлен отчёт по заявке' THEN 'ticket_reports'
      WHEN NEW.entity_type='ticket' THEN 'ticket_status'
      ELSE 'system'
    END;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION serviceflow_enqueue_push_notification()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO push_delivery_queue(notification_id) VALUES(NEW.id) ON CONFLICT(notification_id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS notifications_set_category ON notifications;
CREATE TRIGGER notifications_set_category BEFORE INSERT ON notifications
  FOR EACH ROW EXECUTE FUNCTION serviceflow_set_notification_category();
DROP TRIGGER IF EXISTS notifications_enqueue_push ON notifications;
CREATE TRIGGER notifications_enqueue_push AFTER INSERT ON notifications
  FOR EACH ROW EXECUTE FUNCTION serviceflow_enqueue_push_notification();
