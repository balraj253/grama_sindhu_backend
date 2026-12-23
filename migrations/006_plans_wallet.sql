-- 006_plans_wallet: demo application fee + demo wallet, upgrade plans by device type, GST on payments,
-- and an adjustable login radius (for everyone, and per agent).

ALTER TABLE users
  -- Full accounts: which devices they may use. mobile = 1 phone, desktop = 1 computer, both = 1 of each.
  -- NULL: no plan (demo accounts, and agents added by the office), which allows any 2 devices.
  ADD COLUMN plan                    text CHECK (plan IN ('mobile', 'desktop', 'both')),
  -- Money paid as the application fee (without GST); taken off the upgrade price.
  ADD COLUMN wallet_paise            int NOT NULL DEFAULT 0 CHECK (wallet_paise >= 0),
  -- Demo IDs pay the application fee before their free trial starts.
  ADD COLUMN application_fee_paid_at timestamptz,
  -- This agent's own login radius; NULL uses the default from app_settings.
  ADD COLUMN geofence_radius_m       int CHECK (geofence_radius_m BETWEEN 50 AND 100000);

-- The trial now starts when the application fee is paid, so a demo ID can log in without one.
ALTER TABLE users DROP CONSTRAINT users_demo_has_trial;

-- Demo IDs whose trial already started (before the fee existed) count as paid.
UPDATE users SET application_fee_paid_at = now() WHERE account_type = 'demo' AND trial_ends_at IS NOT NULL;

-- Phone or computer, decided when the session starts (from the browser's user agent).
ALTER TABLE sessions ADD COLUMN device_kind text CHECK (device_kind IN ('mobile', 'desktop'));

ALTER TABLE payments DROP CONSTRAINT payments_purpose_check;
ALTER TABLE payments
  ADD CONSTRAINT payments_purpose_check CHECK (purpose IN ('application_fee', 'upgrade')),
  ADD COLUMN plan              text CHECK (plan IN ('mobile', 'desktop', 'both')),
  ADD COLUMN price_paise       int CHECK (price_paise >= 0),          -- list price, without GST
  ADD COLUMN wallet_used_paise int NOT NULL DEFAULT 0 CHECK (wallet_used_paise >= 0),
  ADD COLUMN taxable_paise     int CHECK (taxable_paise >= 0),        -- price minus wallet
  ADD COLUMN gst_paise         int CHECK (gst_paise >= 0),
  ADD COLUMN invoice_no        text UNIQUE;                           -- given when paid, e.g. GS/2026-27/000001

CREATE SEQUENCE invoice_seq;

-- Settings the admin can change on the website.
CREATE TABLE app_settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by bigint REFERENCES users (id) ON DELETE SET NULL
);
-- Full accounts may log in only within this distance of their centre (metres).
INSERT INTO app_settings (key, value) VALUES ('geofence_radius_m', '3000');
