-- 004_agent_signup: agents sign up on the website (free demo or paid), PAN, the 2-device limit and payments.

ALTER TABLE users
  -- demo: free trial with limited access; real: full access (paid, or added by the office)
  ADD COLUMN account_type  text NOT NULL DEFAULT 'real' CHECK (account_type IN ('demo', 'real')),
  ADD COLUMN signup_type   text CHECK (signup_type IN ('demo', 'real')),  -- how they signed up; NULL = added by the office
  ADD COLUMN trial_ends_at timestamptz,                                   -- demo accounts: end of the free trial
  ADD COLUMN upgraded_at   timestamptz,                                   -- when a demo account became real (payment)
  ADD COLUMN consent_at    timestamptz,                                   -- agreed to the terms and to Aadhaar/PAN being stored

  -- PAN is stored like Aadhaar: encrypted, last 4 characters for display, HMAC to catch duplicates
  ADD COLUMN pan_encrypted bytea,
  ADD COLUMN pan_last4     char(4) CHECK (pan_last4 ~ '^[0-9]{3}[A-Z]$'),
  ADD COLUMN pan_hash      bytea,

  ADD COLUMN pincode             char(6) CHECK (pincode ~ '^[1-9][0-9]{5}$'),
  -- latitude/longitude (002) are the centre's registered location; agents may log in only near it
  ADD COLUMN location_accuracy_m numeric(8, 1) CHECK (location_accuracy_m >= 0),

  ADD CONSTRAINT users_demo_is_agent CHECK (account_type = 'real' OR role_id = 4),
  ADD CONSTRAINT users_demo_has_trial CHECK (account_type = 'real' OR trial_ends_at IS NOT NULL);

CREATE UNIQUE INDEX users_pan_hash_key ON users (pan_hash) WHERE pan_hash IS NOT NULL;
CREATE INDEX users_account_type_idx ON users (account_type) WHERE role_id = 4;

-- Each browser gets a random device id (httpOnly cookie). Agents may be logged in on 2 devices at once.
ALTER TABLE sessions ADD COLUMN device_id text CHECK (char_length(device_id) <= 64);
CREATE INDEX sessions_user_device_idx ON sessions (user_id, device_id);

-- Payments, e.g. turning a demo account into a real one. Kept even if the user is deleted later.
CREATE TABLE payments (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id            bigint REFERENCES users (id) ON DELETE SET NULL,
  purpose            text NOT NULL CHECK (purpose IN ('upgrade')),
  gateway            text NOT NULL CHECK (gateway IN ('fake', 'razorpay')),
  order_ref          text NOT NULL UNIQUE,           -- our order id (or the gateway's)
  gateway_payment_id text,
  amount_paise       int  NOT NULL CHECK (amount_paise > 0),
  currency           char(3) NOT NULL DEFAULT 'INR',
  status             text NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'paid', 'failed')),
  created_at         timestamptz NOT NULL DEFAULT now(),
  paid_at            timestamptz,
  CONSTRAINT payments_paid_has_time CHECK (status <> 'paid' OR paid_at IS NOT NULL)
);
CREATE INDEX payments_user_idx ON payments (user_id, created_at DESC);
