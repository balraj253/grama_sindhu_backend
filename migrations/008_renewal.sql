-- 008_renewal: full accounts renew their membership (2 or 3 years) when it ends.
-- A payment can now be a renewal, and the start of the current membership term is kept, so an office plan change
-- counts the new term from it (not from the first upgrade, which would undo a renewal).

ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_purpose_check;
ALTER TABLE payments ADD CONSTRAINT payments_purpose_check CHECK (purpose IN ('application_fee', 'upgrade', 'renewal'));

ALTER TABLE users ADD COLUMN IF NOT EXISTS membership_started_on date;

UPDATE users SET membership_started_on = (upgraded_at AT TIME ZONE 'Asia/Kolkata')::date
 WHERE account_type = 'real' AND upgraded_at IS NOT NULL AND membership_started_on IS NULL;
