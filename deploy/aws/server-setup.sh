#!/bin/bash
# Grama Sindhu API server: base setup (Amazon Linux 2023, arm64). App deploys come later via SSM.
set -euxo pipefail

dnf -y update
dnf -y install tar xz jq

# Node.js 22 (official build, checksum verified)
cd /tmp
NODE_FILE=$(curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt | awk '/linux-arm64.tar.xz$/ {print $2}')
curl -fsSLO "https://nodejs.org/dist/latest-v22.x/${NODE_FILE}"
curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt | grep " ${NODE_FILE}\$" | sha256sum -c -
mkdir -p /opt/node && tar -xJf "${NODE_FILE}" -C /opt/node --strip-components=1
ln -sf /opt/node/bin/node /usr/local/bin/node
ln -sf /opt/node/bin/npm /usr/local/bin/npm
ln -sf /opt/node/bin/npx /usr/local/bin/npx

# Caddy (HTTPS reverse proxy with automatic certificates), checksum verified
CADDY_VER=$(curl -fsSL https://api.github.com/repos/caddyserver/caddy/releases/latest | jq -r .tag_name | sed 's/^v//')
CADDY_TGZ="caddy_${CADDY_VER}_linux_arm64.tar.gz"
curl -fsSLO "https://github.com/caddyserver/caddy/releases/download/v${CADDY_VER}/${CADDY_TGZ}"
curl -fsSL "https://github.com/caddyserver/caddy/releases/download/v${CADDY_VER}/caddy_${CADDY_VER}_checksums.txt" | grep " ${CADDY_TGZ}\$" | sha512sum -c -
tar -xzf "${CADDY_TGZ}" caddy && install -m 0755 caddy /usr/local/bin/caddy
groupadd --system caddy || true
useradd --system --gid caddy --create-home --home-dir /var/lib/caddy --shell /usr/sbin/nologin caddy || true
mkdir -p /etc/caddy

cat > /etc/systemd/system/caddy.service <<'UNIT'
[Unit]
Description=Caddy
After=network-online.target
Wants=network-online.target

[Service]
Type=notify
User=caddy
Group=caddy
EnvironmentFile=/etc/caddy/caddy.env
ExecStart=/usr/local/bin/caddy run --environ --config /etc/caddy/Caddyfile
ExecReload=/usr/local/bin/caddy reload --config /etc/caddy/Caddyfile --force
TimeoutStopSec=5s
LimitNOFILE=1048576
PrivateTmp=true
ProtectSystem=full
AmbientCapabilities=CAP_NET_BIND_SERVICE

[Install]
WantedBy=multi-user.target
UNIT

# App user and folders
useradd --system --create-home --home-dir /opt/grama-sindhu --shell /usr/sbin/nologin gramasindhu || true
mkdir -p /opt/grama-sindhu/releases /etc/grama-sindhu
chown -R gramasindhu:gramasindhu /opt/grama-sindhu
chmod 750 /etc/grama-sindhu

# RDS certificate bundle, for verified TLS to the database
curl -fsSL -o /etc/grama-sindhu/rds-ca.pem https://truststore.pki.rds.amazonaws.com/ap-south-1/ap-south-1-bundle.pem
chmod 644 /etc/grama-sindhu/rds-ca.pem

cat > /etc/systemd/system/grama-sindhu-api.service <<'UNIT'
[Unit]
Description=Grama Sindhu API
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=gramasindhu
Group=gramasindhu
WorkingDirectory=/opt/grama-sindhu/current
EnvironmentFile=/etc/grama-sindhu/backend.env
ExecStart=/usr/local/bin/node dist/server.js
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadOnlyPaths=/opt/grama-sindhu

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
echo "base setup done" > /var/local/gs-setup-done
