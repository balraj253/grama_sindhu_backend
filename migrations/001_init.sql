-- 001_init: staff roles and logins, location reference data, service areas and enquiries.

-- ---------------------------------------------------------------------------
-- Staff: roles, users, login sessions
-- ---------------------------------------------------------------------------

CREATE TABLE roles (
  id          smallint PRIMARY KEY,
  code        text NOT NULL UNIQUE,          -- used in code: admin, mini_admin, telecaller
  name        text NOT NULL,                 -- shown to people
  description text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          text NOT NULL,
  email         text NOT NULL,
  phone         text,
  password_hash text NOT NULL,
  role_id       smallint NOT NULL REFERENCES roles (id),
  is_active     boolean NOT NULL DEFAULT true,
  last_login_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

-- Only a SHA-256 hash of each session token is stored; the token itself lives in an httpOnly cookie.
CREATE TABLE sessions (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash   bytea NOT NULL UNIQUE,
  expires_at   timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  ip           text,
  user_agent   text
);
CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);

-- ---------------------------------------------------------------------------
-- Locations: State > District > Taluk (sub-district) > Village, keyed by official codes
-- ---------------------------------------------------------------------------

CREATE TABLE states (
  code int PRIMARY KEY,
  name text NOT NULL
);

CREATE TABLE districts (
  code       int PRIMARY KEY,
  state_code int NOT NULL REFERENCES states (code),
  name       text NOT NULL
);
CREATE INDEX districts_state_idx ON districts (state_code, name);

CREATE TABLE taluks (
  code          int PRIMARY KEY,
  district_code int NOT NULL REFERENCES districts (code),
  name          text NOT NULL
);
CREATE INDEX taluks_district_idx ON taluks (district_code, name);

CREATE TABLE villages (
  code       int PRIMARY KEY,
  taluk_code int NOT NULL REFERENCES taluks (code),
  name       text NOT NULL
);
CREATE INDEX villages_taluk_idx ON villages (taluk_code, name);

-- Places under each PIN code, used by the availability check and to pre-fill the form.
--   village:     LGD village with its PIN code (has district, taluk and village codes)
--   town:        LGD urban local body (city/town) with its PIN code (state only)
--   post_office: India Post office, only for PIN codes LGD does not cover (state, sometimes district)
CREATE TABLE pincode_places (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pincode       char(6) NOT NULL CHECK (pincode ~ '^[1-9][0-9]{5}$'),
  kind          text NOT NULL CHECK (kind IN ('village', 'town', 'post_office')),
  name          text NOT NULL,
  state_code    int NOT NULL REFERENCES states (code),
  district_code int REFERENCES districts (code),
  taluk_code    int REFERENCES taluks (code),
  village_code  int REFERENCES villages (code)
);
CREATE INDEX pincode_places_pincode_idx ON pincode_places (pincode);

-- Where agents are available. A row with district_code NULL covers the whole state.
CREATE TABLE service_areas (
  id            int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  state_code    int NOT NULL REFERENCES states (code),
  district_code int REFERENCES districts (code),
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX service_areas_key ON service_areas (state_code, coalesce(district_code, 0));

-- ---------------------------------------------------------------------------
-- Enquiries from the website
-- ---------------------------------------------------------------------------

CREATE TABLE enquiries (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reference        text NOT NULL UNIQUE,     -- shown to the applicant, e.g. GS-26-000042
  applicant_name   text NOT NULL,
  phone            text NOT NULL,            -- 10-digit Indian mobile number
  email            text,
  profession       text NOT NULL CHECK (profession IN ('online_centre', 'personal', 'business', 'other')),
  profession_other text,                     -- free text when profession = 'other'
  state_code       int NOT NULL REFERENCES states (code),
  district_code    int NOT NULL REFERENCES districts (code),
  taluk_code       int NOT NULL REFERENCES taluks (code),
  village_code     int REFERENCES villages (code),
  pincode          char(6) NOT NULL CHECK (pincode ~ '^[1-9][0-9]{5}$'),
  area_available   boolean NOT NULL,         -- was the PIN code in a service area when submitted?
  status           text NOT NULL DEFAULT 'new'
                   CHECK (status IN ('new', 'contacted', 'follow_up', 'converted', 'not_interested', 'closed')),
  assigned_to      bigint REFERENCES users (id) ON DELETE SET NULL,
  notes            text NOT NULL DEFAULT '',
  language         text NOT NULL DEFAULT 'kn' CHECK (language IN ('kn', 'en')),
  ip               text,
  user_agent       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX enquiries_created_idx ON enquiries (created_at DESC);
CREATE INDEX enquiries_status_idx ON enquiries (status, created_at DESC);
CREATE INDEX enquiries_assigned_idx ON enquiries (assigned_to, created_at DESC);
CREATE INDEX enquiries_phone_idx ON enquiries (phone);

CREATE SEQUENCE enquiry_reference_seq;
