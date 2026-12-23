-- 010_demo_lapse: a demo ID whose free trial ended has 2 days to upgrade; after that it is deactivated
-- (is_active = false, reason 'trial_expired') until the office reactivates it, which gives 2 new days.

-- The upgrade deadline after the office reactivated the demo ID (later than the trial end + 2 days).
ALTER TABLE users ADD COLUMN IF NOT EXISTS trial_grace_until timestamptz;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_deactivated_reason_check;
ALTER TABLE users ADD CONSTRAINT users_deactivated_reason_check
  CHECK (deactivated_reason IN ('membership_expired', 'trial_expired', 'office'));

-- Demo IDs whose trial already ended before this rule existed get 2 days from now, not an instant switch-off.
UPDATE users SET trial_grace_until = now() + interval '2 days'
 WHERE account_type = 'demo' AND trial_ends_at IS NOT NULL AND trial_ends_at + interval '2 days' < now();
