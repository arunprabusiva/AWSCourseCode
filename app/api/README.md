# Thendral Tasks API

The REST API of **Thendral Tasks**, the todo app you take from your laptop to
production on AWS in *AWS from Zero to Production*. Node.js 20+.

## Run it

```bash
node server.js                         # in memory: no npm install needed
npm install                            # once, for PostgreSQL support (the pg package)
DATABASE_URL=postgres://tasks:secret@localhost:5432/tasks node server.js
npm test                               # API tests (PostgreSQL test runs if TEST_DATABASE_URL is set)
```

It also serves the built React app from `../frontend/dist`, so in phase 1 one
server runs everything.

## Configuration (environment variables, never in code)

| Variable | Default | Purpose | Stage |
| --- | --- | --- | --- |
| `PORT` | `3000` | Port to listen on | 4 |
| `APP_ENV` | `local` | Environment name: local, dev, test, prod | 4 |
| `APP_VERSION` | `1.0.0` | Release label shown in the UI | 9 |
| `LOG_LEVEL` | `info` | `debug` also logs every request | 18 |
| `DATABASE_URL` | unset (memory) | PostgreSQL connection string | 10 |
| `CORS_ORIGIN` | unset | The frontend's address, once it has its own server | 11 |
| `FRONTEND_DIR` | `../frontend/dist` | Where the built frontend is | 4 |

From stage 13 the database password does not live in an environment file at
all: it comes from AWS Secrets Manager, read with the server's IAM role.

## API

| Method and path | Result |
| --- | --- |
| `GET /api/health` | `200 {"status":"ok"}`, or `503` if the database is unreachable |
| `GET /api/info` | App, version, environment, host name, storage, uptime |
| `GET /api/tasks` | All tasks, oldest first |
| `POST /api/tasks` `{"title":"…"}` | `201` and the new task |
| `PATCH /api/tasks/:id` `{"done":true}` or `{"title":"…"}` | `200` and the task |
| `DELETE /api/tasks/:id` | `204` |

Logs are one JSON object per line on standard output, ready for CloudWatch Logs.
