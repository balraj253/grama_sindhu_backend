-- 009_membership_lapse: a full account whose membership ended has 2 more days to renew; after that it is
-- deactivated (is_active = false) until the office reactivates it. Reactivating gives 2 new days to renew.

-- The last day to renew when the office reactivated a lapsed account (later than the usual end + 2 days).
ALTER TABLE users ADD COLUMN IF NOT EXISTS membership_grace_until date;

-- Why and when the account was turned off: 'membership_expired' (not renewed in time) or 'office'.
ALTER TABLE users ADD COLUMN IF NOT EXISTS deactivated_reason text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS deactivated_at timestamptz;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_deactivated_reason_check;
ALTER TABLE users ADD CONSTRAINT users_deactivated_reason_check CHECK (deactivated_reason IN ('membership_expired', 'office'));
