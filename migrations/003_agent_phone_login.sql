-- 003_agent_phone_login: agents log in with their mobile number, so
--   * a mobile number belongs to one account only,
--   * agents must have a mobile number, and
--   * email is optional for agents (office staff still log in with email).
-- Role ids come from src/lib/roles.ts: 4 = agent.

ALTER TABLE users ALTER COLUMN email DROP NOT NULL;

CREATE UNIQUE INDEX users_phone_key ON users (phone) WHERE phone IS NOT NULL;

ALTER TABLE users
  ADD CONSTRAINT users_phone_format CHECK (phone IS NULL OR phone ~ '^[6-9][0-9]{9}$'),
  ADD CONSTRAINT users_agent_has_phone CHECK (role_id <> 4 OR phone IS NOT NULL),
  ADD CONSTRAINT users_staff_has_email CHECK (role_id = 4 OR email IS NOT NULL);
