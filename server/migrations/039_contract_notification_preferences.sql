UPDATE notification_preferences
SET preferences=preferences||'{"contracts":true}'::jsonb,
    updated_at=now()
WHERE preferences->>'contracts' IS NULL;
