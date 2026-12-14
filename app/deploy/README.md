# Deployment files (stage 10)

The traditional way: everything on one EC2 server.

| File | Goes to | What it does |
| --- | --- | --- |
| `thendral-api.service` | `/etc/systemd/system/` | Runs the API as a service: starts on boot, restarts after a crash |
| `nginx.conf` | `/etc/nginx/conf.d/thendral.conf` | Serves the React build on port 80 and forwards `/api/` to the API |
| `fetch-config.sh` | `/opt/thendral/` (stage 13) | Reads `DATABASE_URL` from Parameter Store (`/tt/prod/database-url`, or `DB_PARAMETER`) into `/run/thendral/env` |
| `parameter-store.conf` | `/etc/systemd/system/thendral-api.service.d/` (stage 13) | Runs the fetch script before every start and reads its result |
| `fetch-config.py` | `/opt/thendral/` (stage 14) | Builds `DATABASE_URL` from the RDS-managed secret (`/tt/prod/db-secret-arn`, `/tt/prod/db-host`) |
| `rds-secret.conf` | `/etc/systemd/system/thendral-api.service.d/` (stage 14) | Replaces `parameter-store.conf`: runs `fetch-config.py` instead |

Layout on the server: `/opt/thendral/api` (the API with `node_modules`),
`/opt/thendral/frontend/dist` (the React build), and `/etc/thendral/api.env`
(`DATABASE_URL=...`, readable by root only, until stage 13 moves it to
Parameter Store; then delete that file).
