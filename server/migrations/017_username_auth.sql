ALTER TABLE users ADD COLUMN IF NOT EXISTS username text;
UPDATE users
SET username=lower(regexp_replace(split_part(email,'@',1),'[^a-zA-Z0-9._-]','','g'))
WHERE username IS NULL AND email IS NOT NULL;
UPDATE users
SET username='user_'||replace(id::text,'-','')
WHERE username IS NULL OR username='';
ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_idx ON users(lower(username));
