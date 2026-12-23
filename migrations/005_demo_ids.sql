-- 005_demo_ids: agents no longer sign up themselves. They apply through the enquiry form; office staff
-- assign enquiries to telecallers, and a telecaller creates the demo ID from the enquiry.
-- Role ids come from src/lib/roles.ts: 4 = agent.

-- Agent IDs shown everywhere: GSDID0001, GSDID0002, ... (kept in users.agent_code).
CREATE SEQUENCE agent_id_seq;

-- Agents created before this get an ID too, oldest first.
WITH numbered AS (
  SELECT id, row_number() OVER (ORDER BY id) AS n FROM users WHERE role_id = 4 AND agent_code IS NULL
)
UPDATE users u SET agent_code = 'GSDID' || lpad(numbered.n::text, greatest(4, length(numbered.n::text)), '0')
  FROM numbered WHERE u.id = numbered.id;
SELECT setval('agent_id_seq', greatest(count(*), 1), count(*) > 0) FROM users WHERE agent_code LIKE 'GSDID%';

-- 'enquiry': created by a telecaller from an enquiry.
ALTER TABLE users DROP CONSTRAINT users_signup_type_check;
ALTER TABLE users ADD CONSTRAINT users_signup_type_check CHECK (signup_type IN ('demo', 'real', 'enquiry'));

-- A demo ID's free trial starts at the agent's first login, so it has no end time until then.
ALTER TABLE users DROP CONSTRAINT users_demo_has_trial;
ALTER TABLE users ADD CONSTRAINT users_demo_has_trial
  CHECK (account_type = 'real' OR trial_ends_at IS NOT NULL OR last_login_at IS NULL);

-- The demo ID created from an enquiry (one per enquiry).
ALTER TABLE enquiries
  ADD COLUMN demo_user_id    bigint REFERENCES users (id) ON DELETE SET NULL,
  ADD COLUMN demo_created_at timestamptz,
  ADD COLUMN demo_created_by bigint REFERENCES users (id) ON DELETE SET NULL;
CREATE INDEX enquiries_demo_user_idx ON enquiries (demo_user_id) WHERE demo_user_id IS NOT NULL;
