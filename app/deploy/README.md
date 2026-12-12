# Deployment files (stage 10)

The traditional way: everything on one EC2 server.

| File | Goes to | What it does |
| --- | --- | --- |
| `thendral-api.service` | `/etc/systemd/system/` | Runs the API as a service: starts on boot, restarts after a crash |
| `nginx.conf` | `/etc/nginx/conf.d/thendral.conf` | Serves the React build on port 80 and forwards `/api/` to the API |

Layout on the server: `/opt/thendral/api` (the API with `node_modules`),
`/opt/thendral/frontend/dist` (the React build), and `/etc/thendral/api.env`
(`DATABASE_URL=...`, readable by root only, until stage 13 moves it to
Parameter Store).
