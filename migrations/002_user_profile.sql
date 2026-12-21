-- 002_user_profile: profile, location, membership and photo details for users (as on the "Edit Agent" form).

ALTER TABLE users
  -- Personal information
  ADD COLUMN agent_code     text,                 -- "Agent ID", e.g. HMAG11422026 (unique when set)
  ADD COLUMN date_of_birth  date,
  ADD COLUMN gender         text CHECK (gender IN ('male', 'female', 'other')),

  -- Aadhaar is never stored in plain text (Aadhaar Act / UIDAI rules):
  ADD COLUMN aadhaar_encrypted bytea,             -- AES-256-GCM: 12-byte IV + ciphertext + 16-byte tag
  ADD COLUMN aadhaar_last4     char(4) CHECK (aadhaar_last4 ~ '^[0-9]{4}$'),  -- for display: XXXX XXXX 1234
  ADD COLUMN aadhaar_hash      bytea,             -- HMAC-SHA256, to spot the same Aadhaar used twice

  -- Location
  ADD COLUMN address                text,
  ADD COLUMN operated_district_code int REFERENCES districts (code),   -- "Operated Area (District)"
  ADD COLUMN operated_taluk_code    int REFERENCES taluks (code),
  ADD COLUMN operated_village_code  int REFERENCES villages (code),    -- "Operated Village"
  ADD COLUMN latitude               numeric(9, 6) CHECK (latitude BETWEEN -90 AND 90),
  ADD COLUMN longitude              numeric(9, 6) CHECK (longitude BETWEEN -180 AND 180),
  ADD COLUMN location_updated_at    timestamptz,

  -- Membership
  ADD COLUMN joining_date           date,
  ADD COLUMN membership_valid_till  date,
  ADD COLUMN account_status         text NOT NULL DEFAULT 'pending'
                                    CHECK (account_status IN ('pending', 'verified', 'suspended', 'rejected')),

  -- Profile photo (the file itself lives in file storage; these columns describe it)
  ADD COLUMN photo_key        text,                -- storage path/key, e.g. users/42/photo-1734500000.webp
  ADD COLUMN photo_mime_type  text CHECK (photo_mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  ADD COLUMN photo_size_bytes int  CHECK (photo_size_bytes > 0),
  ADD COLUMN photo_width      int  CHECK (photo_width > 0),
  ADD COLUMN photo_height     int  CHECK (photo_height > 0),
  ADD COLUMN photo_updated_at timestamptz,

  -- Latitude and longitude are set together or not at all
  ADD CONSTRAINT users_lat_lng_together CHECK ((latitude IS NULL) = (longitude IS NULL)),
  ADD CONSTRAINT users_membership_dates CHECK (membership_valid_till IS NULL OR joining_date IS NULL
                                               OR membership_valid_till >= joining_date);

CREATE UNIQUE INDEX users_agent_code_key ON users (upper(agent_code)) WHERE agent_code IS NOT NULL;
CREATE UNIQUE INDEX users_aadhaar_hash_key ON users (aadhaar_hash) WHERE aadhaar_hash IS NOT NULL;
CREATE INDEX users_operated_district_idx ON users (operated_district_code);
CREATE INDEX users_membership_valid_idx ON users (membership_valid_till);
