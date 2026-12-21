#!/bin/bash
# Deploys backend release __SHA__ on the Grama Sindhu API server. Secrets come from SSM Parameter Store and
# are never printed.
set -euo pipefail
export AWS_DEFAULT_REGION=ap-south-1
SHA="__SHA__"
BUCKET="grama-sindhu-deploy-917068016103"
DB_HOST="grama-sindhu-db.cvkwqg2ac9qs.ap-south-1.rds.amazonaws.com"
REL="/opt/grama-sindhu/releases/${SHA}"
APP_USER=gramasindhu
# Runs as the app user with Node on PATH. KEEP lists extra environment variables to pass through.
as_app() { sudo -u "$APP_USER" -H --preserve-env="${KEEP:-LANG}" /usr/bin/env PATH=/opt/node/bin:/usr/bin:/bin "$@"; }

param() { aws ssm get-parameter --name "/grama-sindhu/prod/$1" --with-decryption --query Parameter.Value --output text; }

echo "== unpack ${SHA}"
rm -rf "$REL" && mkdir -p "$REL"
aws s3 cp --only-show-errors "s3://${BUCKET}/backend/backend-${SHA}.tar.gz" /tmp/backend.tar.gz
tar -xzf /tmp/backend.tar.gz -C "$REL" && rm -f /tmp/backend.tar.gz
chown -R "$APP_USER:$APP_USER" "$REL"

echo "== install + build"
cd "$REL"
as_app npm ci --no-audit --no-fund --loglevel=error
as_app npm run build --silent

echo "== settings"
chown root:"$APP_USER" /etc/grama-sindhu && chmod 750 /etc/grama-sindhu
DB_APP_PASSWORD=$(param DB_APP_PASSWORD)
umask 077
cat > /etc/grama-sindhu/backend.env <<EOF
NODE_ENV=production
PORT=4000
CORS_ORIGIN=https://gramasindhu.com,https://www.gramasindhu.com
DATABASE_URL="postgres://grama_sindhu:${DB_APP_PASSWORD}@${DB_HOST}:5432/grama_sindhu?sslmode=verify-full&sslrootcert=/etc/grama-sindhu/rds-ca.pem"
SESSION_TTL_HOURS=12
COOKIE_SECURE=true
TRUST_PROXY=3
SERVICE_STATES=Karnataka
AADHAAR_SECRET=$(param AADHAAR_SECRET)
DEMO_TRIAL_MINUTES=20
GEOFENCE_RADIUS_M=500
GEOFENCE_ACCURACY_SLACK_M=100
UPGRADE_PRICE_INR=999
PAYMENT_MODE=fake
EOF
chown root:"$APP_USER" /etc/grama-sindhu/backend.env && chmod 640 /etc/grama-sindhu/backend.env
umask 022

if [ ! -f /etc/grama-sindhu/db-initialised ]; then
  echo "== create database and app role (first deploy only)"
  cat > "$REL/db-init.mjs" <<'JS'
import pg from "pg";
const ssl = { ca: (await import("node:fs")).readFileSync("/etc/grama-sindhu/rds-ca.pem", "utf8") };
const admin = new pg.Client({ host: process.env.DB_HOST, user: "gs_master", password: process.env.DB_MASTER_PASSWORD, database: "postgres", ssl });
await admin.connect();
const pw = admin.escapeLiteral(process.env.DB_APP_PASSWORD);
const role = (await admin.query("SELECT 1 FROM pg_roles WHERE rolname = 'grama_sindhu'")).rowCount;
await admin.query(`${role ? "ALTER" : "CREATE"} ROLE grama_sindhu WITH LOGIN PASSWORD ${pw}`);
await admin.query("GRANT grama_sindhu TO gs_master");
const db = (await admin.query("SELECT 1 FROM pg_database WHERE datname = 'grama_sindhu'")).rowCount;
if (!db) await admin.query("CREATE DATABASE grama_sindhu OWNER grama_sindhu ENCODING 'UTF8' TEMPLATE template0");
await admin.query("REVOKE ALL ON DATABASE grama_sindhu FROM PUBLIC");
await admin.end();
console.log(`role ${role ? "updated" : "created"}, database ${db ? "already there" : "created"}`);
JS
  chown "$APP_USER" "$REL/db-init.mjs"
  DB_HOST="$DB_HOST" DB_MASTER_PASSWORD="$(param DB_MASTER_PASSWORD)" DB_APP_PASSWORD="$DB_APP_PASSWORD" \
    KEEP=DB_HOST,DB_MASTER_PASSWORD,DB_APP_PASSWORD as_app bash -c "cd '$REL' && node db-init.mjs"
  rm -f "$REL/db-init.mjs"
fi
unset DB_APP_PASSWORD

run_env() { as_app bash -c "set -a; . /etc/grama-sindhu/backend.env; set +a; cd '$REL'; $1"; }
echo "== migrate"
run_env "node_modules/.bin/tsx src/db/migrate.ts"
if [ ! -f /etc/grama-sindhu/db-initialised ]; then
  echo "== import locations (first deploy only)"
  run_env "node_modules/.bin/tsx src/scripts/import-locations.ts"
fi
echo "== seed"
ADMIN_PASSWORD="$(param ADMIN_PASSWORD)" KEEP=ADMIN_PASSWORD as_app bash -c "set -a; . /etc/grama-sindhu/backend.env; set +a; export ADMIN_NAME=Admin ADMIN_EMAIL=admin@gramasindhu.com; cd '$REL'; node_modules/.bin/tsx src/db/seed.ts"
touch /etc/grama-sindhu/db-initialised

echo "== switch + restart"
ln -sfn "$REL" /opt/grama-sindhu/current
systemctl enable --now grama-sindhu-api >/dev/null 2>&1 || true
systemctl restart grama-sindhu-api
sleep 3
systemctl is-active grama-sindhu-api
curl -fsS http://127.0.0.1:4000/api/health && echo

echo "== caddy"
umask 077
printf 'BACKEND_PROXY_SECRET=%s\n' "$(param BACKEND_PROXY_SECRET)" > /etc/caddy/caddy.env
chown root:caddy /etc/caddy/caddy.env && chmod 640 /etc/caddy/caddy.env
umask 022
mkdir -p /var/log/caddy && chown caddy:caddy /var/log/caddy
cat > /etc/caddy/Caddyfile <<'CADDY'
{
	# The website's server forwards the visitor IP in X-Forwarded-For; only requests carrying the
	# shared secret reach the API, so the forwarded IP can be trusted.
	servers {
		trusted_proxies static 0.0.0.0/0 ::/0
	}
}

api.gramasindhu.com {
	@fromWebsite header X-GS-Proxy-Secret {$BACKEND_PROXY_SECRET}
	handle @fromWebsite {
		request_header -X-GS-Proxy-Secret
		reverse_proxy 127.0.0.1:4000
	}
	handle {
		respond "Forbidden" 403
	}
	log {
		output file /var/log/caddy/access.log {
			roll_size 20MiB
			roll_keep 5
		}
		format filter {
			request>headers>X-Gs-Proxy-Secret delete
			request>headers>Cookie delete
			resp_headers>Set-Cookie delete
		}
	}
}
CADDY
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 && echo "Caddyfile valid"
systemctl enable caddy >/dev/null 2>&1
systemctl restart caddy
sleep 2
systemctl is-active caddy

echo "== keep the last 3 releases"
ls -1dt /opt/grama-sindhu/releases/* | tail -n +4 | xargs -r rm -rf
echo "deployed ${SHA}"
