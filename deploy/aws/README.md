# Production on AWS (ap-south-1, Mumbai)

```
Visitor ─▶ gramasindhu.com (AWS Amplify, Next.js)
             │  /api/* rewrite + X-GS-Proxy-Secret header (src/proxy.ts in the frontend)
             ▼
           api.gramasindhu.com ─ EC2 t4g.small "grama-sindhu-api" (Elastic IP 3.108.176.196)
             │  Caddy: HTTPS (Let's Encrypt), rejects requests without the secret (403)
             ▼
           Node API on 127.0.0.1:4000 (systemd: grama-sindhu-api)
             │  TLS (verify-full)
             ▼
           RDS PostgreSQL 16 "grama-sindhu-db" (private, encrypted, 7-day backups, deletion protection)
```

| What | Where |
| --- | --- |
| Secrets | SSM Parameter Store, `/grama-sindhu/prod/*` (SecureString): `DB_MASTER_PASSWORD`, `DB_APP_PASSWORD`, `AADHAAR_SECRET`, `ADMIN_PASSWORD`, `BACKEND_PROXY_SECRET` |
| Server settings | `/etc/grama-sindhu/backend.env` (written by `server-deploy.sh`) |
| Releases | `/opt/grama-sindhu/releases/<commit>`, `current` points to the live one (last 3 kept) |
| Deploy packages | S3 `grama-sindhu-deploy-917068016103` (private) |
| Website settings | Amplify app `grama_sindhu_frontend`: `BACKEND_URL`, `BACKEND_PROXY_SECRET` |
| Security groups | `grama-sindhu-api` (80/443 only, no SSH), `grama-sindhu-db` (5432 from the API only) |

**Back up `AADHAAR_SECRET`.** Without it the stored Aadhaar and PAN numbers cannot be read.

## Deploy a new backend version

Commit (and push) first, then from this repo:

```powershell
powershell -File deploy\aws\deploy.ps1
```

It packages the committed code, uploads it and runs `server-deploy.sh` on the server through SSM: install,
build, database migrations, restart. The website (frontend) deploys itself when `main` changes on GitHub.

## Server access

There is no SSH. Use **Systems Manager → Session Manager** in the AWS console, or
`aws ssm start-session --target <instance-id>` (needs the Session Manager plugin). Logs:
`journalctl -u grama-sindhu-api`, `/var/log/caddy/access.log`.

## Notes

- `TRUST_PROXY=3`: the visitor IP is 3 hops back in `X-Forwarded-For` (Amplify CDN, Amplify server, Caddy).
  Only requests with the shared secret reach the API, so this header cannot be faked from outside.
- `PAYMENT_MODE=fake`: the test payment screen is on in production on purpose until Razorpay is added.
- `server-setup.sh` is the first-boot script used to create the server (Node 22, Caddy, systemd units).
