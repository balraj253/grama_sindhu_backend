# grama_sindhu_backend

REST API for Grama Sindhu, built with **Node.js + Express 5 + TypeScript + PostgreSQL**.

It powers the website's "Enquire now" flow (PIN code check → applicant form) and the staff area at
`/admin` on the website, where admins, mini admins and telecallers work through the enquiries.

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
| `npm run db:migrate`          | Apply new SQL files from `migrations/`                                   |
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
| `DATABASE_ADMIN_URL` | –                       | Superuser login, only for `npm run db:create`                      |
| `SESSION_TTL_HOURS`  | `12`                    | How long a staff login lasts                                       |
| `COOKIE_SECURE`      | `true` in production    | Send the login cookie over HTTPS only                              |
| `TRUST_PROXY`        | `1`                     | Proxies in front of the API (the website's `/api` rewrite is one)  |
| `ADMIN_NAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` | – | First admin login, created by `npm run db:seed`                |
| `SERVICE_STATES`     | `Karnataka`             | States where agents are available (used by `db:seed`)              |
| `AADHAAR_SECRET`     | –                       | Key for encrypting Aadhaar and PAN numbers (32+ random characters). Back it up |
| `DEMO_TRIAL_MINUTES` | `20`                    | How long a demo agent account can use services                     |
| `GEOFENCE_RADIUS_M`  | `500`                   | Agents can log in only within this distance of their registered location |
| `GEOFENCE_ACCURACY_SLACK_M` | `100`            | Extra metres allowed for GPS inaccuracy (the phone's reported accuracy, up to this much) |
| `UPGRADE_PRICE_INR`  | `999`                   | Price of upgrading a demo account to a full account                |
| `PAYMENT_MODE`       | `fake` (`off` in production) | `fake` = test payment screen, no money charged (anyone can upgrade for free). Off in production unless set |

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

Logins (login cookie). Staff log in on the website's `/admin` page with their email; agents log in on
`/agent` with their mobile number. Both are rate limited (10 tries per 15 minutes per IP, shared).

| Method & path                     | Who                           | Description                                   |
| --------------------------------- | ----------------------------- | --------------------------------------------- |
| `POST /api/auth/login`            | staff                         | `{ email, password }`, sets an httpOnly cookie |
| `POST /api/auth/agent-login`      | agents                        | `{ phone, password, location: { lat, lng, accuracy }, logoutOtherDevices? }`; accepts `+91`, spaces and dashes in the number. See "Agent accounts" below |
| `POST /api/auth/agent-signup`     | anyone (per IP: 30 attempts per 15 min, 5 accounts created per hour) | `{ plan: "demo" \| "real", name, phone, email, dateOfBirth, gender, aadhaar, pan, address, stateCode, districtCode, talukCode, villageCode?, pincode, location, password, confirmPassword, consent: true }`. Creates the agent, logs them in, returns `{ next: "home" \| "payment" }` |
| `POST /api/auth/logout`           | logged in                     | Ends the session                              |
| `GET /api/auth/me`                | logged in                     | The current user (staff or agent)             |
| `GET /api/agent/me`               | agent                         | `{ profile, devices, maxDevices, geofenceRadiusM, upgrade: { priceInr, available }, serverTime }`. Aadhaar and PAN masked |
| `POST /api/agent/devices/logout-others` | agent                   | Logs out every other device                   |
| `POST /api/agent/upgrade/order`   | demo agent                    | Starts an upgrade payment: `{ orderRef, amountPaise, currency, gateway }` |
| `POST /api/agent/upgrade/confirm` | demo agent                    | `{ orderRef }`. Test payments only (`PAYMENT_MODE=fake`): marks it paid and makes the account full |
| `POST /api/auth/change-password`  | logged in                     | `{ currentPassword, newPassword }` (any password: agents 6+ characters, staff 10+); keeps this session, logs out other devices. Rate limited |
| `GET /api/admin/enquiries`        | admin, mini admin, telecaller | List with `status`, `q`, `assigned`, `page` filters and per-status counts. Telecallers see only enquiries assigned to them |
| `GET /api/admin/enquiries/:id`    | same                          | One enquiry                                   |
| `PATCH /api/admin/enquiries/:id`  | same                          | `{ status?, notes?, assignedTo? }`; only admins and mini admins can assign |
| `GET /api/admin/staff`            | admin, mini admin             | Active staff, for assigning                   |
| `GET /api/admin/users`            | admin, mini admin             | Users page: `role`, `status` (all/active/inactive), `q`, `page` filters, per-role counts and the roles you may give |
| `POST /api/admin/users`           | same                          | `{ name, email?, phone?, role }`; returns the new password once |
| `PATCH /api/admin/users/:id`      | same                          | `{ name?, email?, phone?, role?, isActive?, resetLocation? }`; deactivating logs them out everywhere. `resetLocation` clears an agent's registered location so their next login saves a new one |
| `POST /api/admin/users/:id/reset-password` | same                 | New password, returned once; logs them out everywhere |

Staff need an email; agents need a mobile number (email optional). Mobile numbers and emails are unique
across all users (`003_agent_phone_login.sql`). Admins manage every user; mini admins manage only telecallers and agents. Nobody can change their own
role, deactivate themselves or reset their own password, so the last admin cannot lock everyone out.

## Agent accounts (demo and full)

`users.account_type` is `demo` or `real` (`004_agent_signup.sql`). Staff are always `real`.

- **Demo sign-up** (`plan: "demo"`): the account can use services for `DEMO_TRIAL_MINUTES`
  (`trial_ends_at`). After that it must upgrade.
- **Full sign-up** (`plan: "real"`): the account starts as `demo` with no trial and is waiting for
  payment. It becomes `real` once the payment is confirmed.
- **Upgrade**: `upgrade/order` creates a row in `payments`; `upgrade/confirm` marks it paid and sets
  `account_type = 'real'` and `upgraded_at`. Only the fake test gateway exists so far; a real gateway
  (e.g. Razorpay) must confirm payments from its signed webhook, never from the browser.
- **Service endpoints** (still to be built) should use the `requireFullAccess` middleware. It returns
  `402 { code: "upgrade_required" }` for a demo account whose trial has ended.

Login rules for agents (checked on the server, after the password):

1. **Location.** The browser sends its GPS position (`400 location_required` without it). The first
   login (or sign-up) saves it as the agent's centre. Later logins more than `GEOFENCE_RADIUS_M` away
   (plus the GPS accuracy, up to `GEOFENCE_ACCURACY_SLACK_M`) get `403 too_far` with `{ distance, radius }`.
   An admin can reset the location on the Users page. A browser can fake its location, so this is a
   deterrent, not a guarantee.
2. **Two devices.** Each browser gets a `gs_device` cookie. If two other devices are already logged in,
   the login gets `409 device_limit` with the device list; sending `logoutOtherDevices: true` logs
   them out and continues.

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
