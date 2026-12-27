# grama_sindhu_backend

REST API for Grama Sindhu, built with **Node.js + Express 5 + TypeScript + PostgreSQL**.

It powers the website's "Enquire now" flow (PIN code check → applicant form) and the staff area on
the website, where admins, mini admins and telecallers work through the enquiries. Each role has its
own login page: `/admin`, `/mini-admin`, `/telecaller` (and `/agent` for agents).

## Requirements

- Node.js 22.9+ (uses `--env-file-if-exists`)
- PostgreSQL 14+

## Getting started

```bash
npm install
cp .env.example .env        # then edit it (see below)
npm run db:create           # one time, local only: creates the database and its login
npm run db:setup            # tables, location data, roles and the first admin login
npm run dev                 # http://localhost:4000
```

`npm run db:create` needs `DATABASE_ADMIN_URL` in `.env`, a superuser login such as
`postgres://postgres:YOUR_POSTGRES_PASSWORD@localhost:5432/postgres`. It creates a `grama_sindhu`
role with a random password, creates the `grama_sindhu` database and writes `DATABASE_URL` into `.env`.
Delete the `DATABASE_ADMIN_URL` line afterwards. On a hosted database, create the database yourself
and set `DATABASE_URL` directly.

All tables and sequences live in their own schema, `gs_prod` (`DB_SCHEMA`), never in `public`. Every
database connection of the app uses `search_path=gs_prod`, so the SQL in the code and in `migrations/`
does not name the schema. `npm run db:migrate` first creates the schema and moves anything the app's
login still owns in `public` into it, in one transaction (rows, indexes, constraints and sequence values
move with the tables), then applies new migrations. To look at the data in `psql`, run
`SET search_path = gs_prod;` or write `gs_prod.users`.

`npm run db:seed` (part of `db:setup`) creates the admin login from `ADMIN_EMAIL`. Leave
`ADMIN_PASSWORD` empty to have a password generated; it is printed **once**, so save it.

Check it's running: `GET http://localhost:4000/api/health`

## Scripts

| Script                        | Description                                                              |
| ----------------------------- | ------------------------------------------------------------------------ |
| `npm run dev`                 | Start in watch mode with `tsx`                                           |
| `npm run build`               | Compile TypeScript to `dist/`                                            |
| `npm start`                   | Run the compiled server                                                  |
| `npm run typecheck`           | Type-check without emitting                                              |
| `npm run db:create`           | Local only: create the database and app login from `DATABASE_ADMIN_URL`  |
| `npm run db:migrate`          | Create the `gs_prod` schema (moving tables out of `public`), then apply new SQL files from `migrations/` |
| `npm run db:import-locations` | Load `data/locations/` (states → villages, PIN codes) into the database  |
| `npm run db:seed`             | Roles, service areas and the first admin login (safe to re-run)          |
| `npm run db:setup`            | `db:migrate` + `db:import-locations` + `db:seed`                         |
| `npm run user:create`         | Add a login, e.g. `npm run user:create -- --name "Priya" --email priya@example.com --role telecaller` (agents: `--phone 9876543210` instead of `--email`) |
| `npm run data:build-locations`| Rebuild `data/locations/` from the latest government data (rarely needed) |

> **Windows PowerShell:** PowerShell's `npm` wrapper drops the `--`, so the options reach npm instead of
> the script. Type `npm.cmd` instead, e.g. `npm.cmd run user:create -- --name "Priya" --email priya@example.com --role telecaller`.

## Environment variables

| Name                 | Default                 | Description                                                        |
| -------------------- | ----------------------- | ------------------------------------------------------------------ |
| `NODE_ENV`           | `development`           | `development` / `production`                                       |
| `PORT`               | `4000`                  | HTTP port                                                          |
| `CORS_ORIGIN`        | `http://localhost:3000` | Comma-separated list of allowed origins                            |
| `DATABASE_URL`       | –                       | `postgres://USER:PASSWORD@HOST:5432/DATABASE`                      |
| `DB_SCHEMA`          | `gs_prod`               | Schema that holds all the app's tables (not `public`, see below)   |
| `DATABASE_ADMIN_URL` | –                       | Superuser login, only for `npm run db:create`                      |
| `SESSION_TTL_HOURS`  | `12`                    | How long a staff login lasts                                       |
| `COOKIE_SECURE`      | `true` in production    | Send the login cookie over HTTPS only                              |
| `TRUST_PROXY`        | `1`                     | Proxies in front of the API (the website's `/api` rewrite is one)  |
| `ADMIN_NAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` | – | First admin login, created by `npm run db:seed`                |
| `SERVICE_STATES`     | `Karnataka`             | States where agents are available (used by `db:seed`)              |
| `AADHAAR_SECRET`     | –                       | Key for encrypting Aadhaar and PAN numbers (32+ random characters). Back it up |
| `DEMO_TRIAL_MINUTES` | `20`                    | How long a demo ID can use services after paying the application fee |
| `GEOFENCE_RADIUS_M`  | `3000`                  | Fallback login radius for full accounts. The real value is set on the admin Users page (`app_settings`) |
| `GEOFENCE_ACCURACY_SLACK_M` | `100`            | Extra metres allowed for GPS inaccuracy (the phone's reported accuracy, up to this much) |
| `PAYMENT_MODE`       | `fake` (`off` in production) | `fake` = test payment screen, no money charged (anyone can pay the fee and upgrade for free). Off in production unless set |

## API

Public (rate-limited):

| Method & path                         | Description                                                    |
| ------------------------------------- | -------------------------------------------------------------- |
| `GET /api/availability/:pincode`      | Is an agent available? Also returns state, district and taluk  |
| `GET /api/locations/states`           | Dropdown: states                                               |
| `GET /api/locations/districts?state=` | Dropdown: districts of a state                                 |
| `GET /api/locations/taluks?district=` | Dropdown: taluks of a district                                 |
| `GET /api/locations/villages?taluk=`  | Dropdown: villages of a taluk                                  |
| `POST /api/enquiries`                 | Submit the applicant form; returns a reference like `GS-26-000001` |

Logins (login cookie). Staff log in with their email on their role's page on the website (`/admin`,
`/mini-admin` or `/telecaller`); agents log in on `/agent` with their mobile number. Both are rate limited (10 tries per 15 minutes per IP, shared).

| Method & path                     | Who                           | Description                                   |
| --------------------------------- | ----------------------------- | --------------------------------------------- |
| `POST /api/auth/login`            | staff                         | `{ email, password }`, sets an httpOnly cookie |
| `POST /api/auth/agent-login`      | agents                        | `{ phone, password, location?: { lat, lng, accuracy }, deviceKind?: "mobile" \| "desktop", logoutOtherDevices? }` (location required for full accounts); accepts `+91`, spaces and dashes in the number. See "Agent accounts" below |
| `POST /api/auth/logout`           | logged in                     | Ends the session                              |
| `GET /api/auth/me`                | logged in                     | The current user (staff or agent)             |
| `GET /api/agent/me`               | agent                         | `{ profile, devices, deviceSlots, maxDevices, geofenceRadiusM, trialMinutes, pricing: { gstPercent, applicationFee, walletInr, plans }, membership: { validTill, daysLeft, expired, renewable, renewWindowDays, plans }, paymentsAvailable, payments, serverTime }`. Aadhaar and PAN masked; `pricing.plans` are already priced with the wallet and GST, `membership.plans` are renewal prices |
| `POST /api/agent/devices/logout-others` | agent                   | Logs out every other device                   |
| `POST /api/agent/application-fee/order` | demo agent, fee unpaid  | Starts the application fee payment (₹190 + GST): `{ orderRef, amountPaise, totalInr, gstInr, ... }` |
| `POST /api/agent/upgrade/order`   | demo agent                    | `{ plan: "mobile" \| "desktop" \| "both" \| "premium", name, email, dateOfBirth, gender, aadhaar?, pan?, address, stateCode, districtCode, talukCode, villageCode?, pincode, consent: true }`. Saves the details, then starts the payment: plan price minus wallet, plus GST |
| `POST /api/agent/renew/order`     | full agent, membership ending within 30 days or ended | `{ plan }`. Starts the renewal payment: full plan price + GST. `409` too early or for a permanent membership |
| `POST /api/agent/payments/confirm` | agent                        | `{ orderRef }`. Test payments only (`PAYMENT_MODE=fake`): marks it paid and gives it a GST invoice number. Fee: credits the wallet and starts the trial. Upgrade: makes the account full and logs it out everywhere (`{ purpose, invoiceNo, loggedOut }`). Renewal: the new term (`membershipValidTill`, null = permanent); logs out only if the plan changed |
| `POST /api/auth/change-password`  | logged in                     | `{ currentPassword, newPassword }` (any password: agents 6+ characters, staff 10+); keeps this session, logs out other devices. Rate limited |
| `GET /api/admin/enquiries`        | admin, mini admin, telecaller | List with `status`, `q`, `assigned`, `page`, `pageSize` filters and per-status counts. Telecallers see only enquiries assigned to them. Each enquiry includes `demoId` once a demo ID is made for it, plus `demoAccountType` (`demo`/`real`), `demoPlan` and `upgradeInr` (upgrade amount paid, with GST) |
| `GET /api/admin/enquiries/:id/account` | same                     | The enquiry's agent account and its paid payments: `{ account: null }` without a demo ID, else `{ account: { agentId, accountType, plan, isActive, applicationFeePaidAt, trialEndsAt, upgradedAt, membershipValidTill, payments: [{ purpose, plan, invoiceNo, paidAt, priceInr, walletUsedInr, gstInr, totalInr }] } }`. Telecallers: only their assigned enquiries (`404` otherwise) |
| `GET /api/admin/enquiries/:id`    | same                          | One enquiry                                   |
| `PATCH /api/admin/enquiries/:id`  | same                          | `{ status?, notes?, assignedTo? }`; only admins and mini admins can assign |
| `POST /api/admin/enquiries/assign` | admin, mini admin            | Bulk assign: `{ ids: number[] (1-500), assignedTo: staffId \| null }`; returns `{ updated }` |
| `POST /api/admin/enquiries/:id/demo-id` | admin, mini admin, the assigned telecaller | Creates a demo agent login from the enquiry (name, mobile, email if free, area) with the next `GSDID` ID and the default password (first name + `@123`); marks the enquiry `converted`. Returns `{ login: { demoId, name, phone, password, language, trialMinutes }, enquiry }` once. `409` if the enquiry already has one (`demo_exists`) or the mobile number is already a user (`phone_taken`) |
| `POST /api/admin/enquiries/:id/demo-id/reset-password` | same | Resets that demo login to the default password (telecallers only while it is still a demo account); logs it out everywhere; returns `{ login }` |
| `GET /api/admin/staff`            | admin, mini admin             | Active staff, for assigning                   |
| `GET /api/admin/users`            | admin, mini admin             | Users page: `role`, `status` (all/active/inactive), `q`, `page` filters, per-role counts and the roles you may give |
| `POST /api/admin/users`           | same                          | `{ name, email?, phone?, role }`; the password is the default (first name + `@123`), returned once |
| `GET /api/admin/users/:id/details` | same                         | `{ user, agent }`: for agents their profile, area, masked Aadhaar/PAN, wallet, fee/trial/upgrade dates, own login radius, centre, devices and payments |
| `PATCH /api/admin/users/:id`      | same                          | `{ name?, email?, phone?, role?, isActive?, resetLocation? }`, and for agents also `dateOfBirth?, gender?, address?, stateCode?+districtCode?+talukCode?, villageCode?, pincode?, aadhaar?, pan?, plan? (null = any 2 devices), accountType?, geofenceRadiusM? (null = default)`. Deactivating, or changing the plan or account type, logs them out everywhere. `resetLocation` clears an agent's registered location so their next login saves a new one |
| `POST /api/admin/users/:id/reset-password` | same                 | `{ password? }`: sets that password (agents 6+ characters, staff 10+), or resets it to the default (first name + `@123`) and returns it once; logs them out everywhere |
| `GET /api/admin/settings`         | same                          | `{ geofenceRadiusM }`: the login radius for every full account |
| `PUT /api/admin/settings`         | admin                         | `{ geofenceRadiusM }` (50 to 100000 metres) |

Staff need an email; agents need a mobile number (email optional). Mobile numbers and emails are unique
across all users (`003_agent_phone_login.sql`). Admins manage every user; mini admins manage only telecallers and agents. Nobody can change their own
role, deactivate themselves or reset their own password, so the last admin cannot lock everyone out.

**Default passwords.** Passwords the office gives out (new demo IDs, new users, resets) are the person's
first name + `@123`, e.g. "Ramesh Kumar" → `Ramesh@123` (`defaultPassword` in `src/lib/password.ts`; a
name with no English letters gives `GramaSindhu@123`). The owner chose this so it can be told over the
phone. It is easy to guess for anyone who knows the name, so people should change it after logging in.
The first admin (`npm run db:seed`) and `npm run user:create` still use `ADMIN_PASSWORD` or a random one.

## Agent accounts (demo and full)

`users.account_type` is `demo` or `real` (`004_agent_signup.sql`). Staff are always `real`.
Every agent gets an ID `GSDID0001`, `GSDID0002`, ... (`users.agent_code`, from the `agent_id_seq`
sequence, `005_demo_ids.sql`).

- **No self sign-up.** People apply with the enquiry form ("Apply for demo ID" on the login page). A
  manager assigns enquiries to telecallers (one by one or in bulk); the telecaller calls the applicant
  and presses "Create demo ID", which makes the demo login (`signup_type = 'enquiry'`) and shows the
  mobile number, password and login link once, to send to the applicant.
- **Application fee** (`006_plans_wallet.sql`): after logging in, a demo ID must pay ₹190 + 18% GST
  (₹224.20) before anything else. The ₹190 goes into the agent's demo wallet (`users.wallet_paise`) and the trial
  starts: `trial_ends_at` = now + `DEMO_TRIAL_MINUTES`. After that the account must upgrade.
- **Upgrade plans** (`src/lib/pricing.ts`): `mobile` ₹1,500 (one phone, 2-year membership), `desktop`
  ₹1,850 (one computer, 2 years), `both` ₹2,699 (one of each, 3 years), `premium` ₹7,000 (two phones and
  two computers, plus the centre name board; permanent membership; `007_premium_plan.sql`). Paying sets
  `membership_valid_till` (the last valid day, India date; empty = permanent) and `membership_started_on`;
  changing the plan on the Users page recounts it from the start of the current term. The agent fills in their details, then pays the plan price minus the wallet,
  plus 18% GST. Paying sets `account_type = 'real'`, the plan and `upgraded_at`, empties the wallet,
  clears the centre and logs the agent out; the first full login saves the new centre.
- **Renewal** (`008_renewal.sql`): from 30 days before the membership ends (and any time after), a full
  account can renew with any plan at the full plan price + 18% GST (no wallet). The new term follows the
  old end date without a gap, or starts today if it had already ended; premium makes it permanent. A
  different plan logs the agent out (device rules changed); the same plan keeps them logged in. Once it
  has ended the agent can still log in, but the agent site shows the renewal popup and locks services.
- **Not renewed** (`009_membership_lapse.sql`, `src/lib/membership.ts`): the agent has 2 more days after
  the end date (`GRACE_DAYS`). After that the account is deactivated (`is_active = false`,
  `deactivated_reason = 'membership_expired'`) and logged out: at once for its sessions and logins, and by a
  check at server start and every hour for the Users page. Login then answers
  `403 { code: "membership_lapsed" }` (only after the right password). Reactivating it on the Users page
  gives 2 new days from that day (`membership_grace_until`) to log in and renew. Turning an account off by
  hand records `deactivated_reason = 'office'`.
- **Demo ID not upgraded** (`010_demo_lapse.sql`, `src/lib/membership.ts`): when the free trial ends the
  demo ID has 2 days (48 hours, `GRACE_DAYS`) to upgrade; `/agent/me` gives the moment as
  `profile.upgradeDeadline` and the upgrade popup shows it. After that it is deactivated the same way
  (`deactivated_reason = 'trial_expired'`), and login answers `403 { code: "demo_lapsed" }`. Reactivating it
  on the Users page gives 2 new days from that moment (`trial_grace_until`). Demo IDs whose trial had
  already ended when 010 ran got 2 days from then. A demo ID that has not paid the application fee has no
  trial yet, so this does not apply to it.
- **Payments**: every paid payment gets a GST invoice number `GS/2026-27/000001` (`invoice_seq`, per
  Indian financial year in the text). Only the fake test gateway exists so far; a real gateway
  (e.g. Razorpay) must confirm payments from its signed webhook, never from the browser.
- **Service endpoints** (still to be built) should use the `requireFullAccess` middleware. It returns
  `402 { code: "fee_required" }` for a demo ID that has not paid the application fee and
  `402 { code: "upgrade_required" }` for one whose trial has ended, and
  `402 { code: "membership_expired" }` for a full account whose membership has ended.

Login rules for agents (checked on the server, after the password):

1. **Location (full accounts only; demo IDs log in from anywhere).** The browser sends its GPS position
   (`400 location_required` without it). The first full login saves it as the agent's centre. Later
   logins farther than the agent's own radius, or else the default (admin Users page, `app_settings`,
   3 km to start; `GEOFENCE_RADIUS_M` if unset), plus the GPS accuracy up to `GEOFENCE_ACCURACY_SLACK_M`,
   get `403 too_far` with `{ distance, radius }`. An admin can reset the location on the Users page. A browser can fake its location, so this is a
   deterrent, not a guarantee.
2. **Devices.** Each browser gets a `gs_device` cookie and is counted as a phone or a computer (from
   the browser's user agent; a browser can pretend, so this too is a deterrent). A full account logs in
   only on its plan's devices: one phone, one computer, one of each, or two of each; another kind gets
   `403 device_not_allowed`. Demo IDs and agents without a plan may use any two devices. When the slot
   is taken the login gets `409 device_limit` with the device list; sending `logoutOtherDevices: true`
   logs out the least recently used device of that kind and continues.

Aadhaar and PAN are both encrypted like Aadhaar below (`src/lib/sensitive.ts`), with a lookup HMAC so
each one can be registered only once.

## Roles

| Role         | Can                                                                 |
| ------------ | ------------------------------------------------------------------- |
| `admin`      | Everything: all enquiries, assigning, and (later) managing staff    |
| `mini_admin` | See all enquiries, assign them, update status and notes             |
| `telecaller` | See enquiries assigned to them, update status and call notes        |
| `agent`      | Village service agent with a profile (operated area, membership, photo). Logs in on `/agent` with mobile number + password and sees their own details. No access to the staff area; enquiries are assigned to staff only |

Roles are seeded from `src/lib/roles.ts` by `npm run db:seed`. Add an agent on the admin Users page, or with
`npm run user:create -- --name "Name" --phone 9876543210 --role agent`.

## Database

Tables (see `migrations/`): `roles`, `users`, `sessions`, `states`, `districts`, `taluks`,
`villages`, `pincode_places`, `service_areas`, `enquiries`, `payments`.

- `users` also holds profile details (`002_user_profile.sql`): agent ID, date of birth, gender,
  address, operated district/taluk/village, latitude/longitude, joining date, membership valid till,
  account status (pending / verified / suspended / rejected) and profile photo details (storage key,
  type, size, dimensions). The photo file itself goes to file storage, not the database.
- Aadhaar numbers are never stored in plain text: AES-256-GCM encrypted (`AADHAAR_SECRET`), plus the
  last 4 digits for display and an HMAC to catch duplicates (`src/lib/aadhaar.ts`). Back up
  `AADHAAR_SECRET`; without it the stored numbers cannot be read.
- Passwords are hashed with scrypt; login sessions are stored as SHA-256 hashes of the cookie token.
- A PIN code is "available" when its state (or district) has a row in `service_areas`.
- Location data comes from the Government of India's Local Government Directory and India Post
  (open data, GODL); see `data/locations/SOURCE.md`.

## Production

Runs on AWS (EC2 + RDS PostgreSQL, Mumbai) at `https://api.gramasindhu.com`, used by the website through its
`/api` rewrite. Architecture, secrets and the one-command deploy are in [deploy/aws/README.md](deploy/aws/README.md).

## Project structure

```
migrations/                 # SQL migrations, applied in name order
data/locations/             # Location snapshot (gzipped TSV) + SOURCE.md
src/
├── app.ts                  # Express app factory (middleware + routes)
├── server.ts               # Entry point: starts HTTP server, graceful shutdown
├── config/env.ts           # Typed environment config
├── db/                     # pool, migrate, seed, create-database
├── lib/                    # passwords, sessions, roles, PIN code lookup, validation
├── middleware/             # auth (login + roles), rate limits, error handler
├── routes/                 # health, availability, locations, enquiries, auth, admin
└── scripts/                # import-locations, build-location-snapshot, create-user
```
