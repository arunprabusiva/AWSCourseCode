// Thendral Tasks API: the sample application for "AWS from Zero to Production".
//
// A small todo app's REST API. It serves the built React frontend too, so in
// phase 1 one server runs everything; from stage 11 the frontend moves to its
// own server and later to S3 + CloudFront, and this process is only the API.
//
// Configuration comes only from environment variables (never from code):
//   PORT          port to listen on                         (default 3000)
//   APP_ENV       environment name: local, dev, test, prod  (default "local")
//   APP_VERSION   release label shown in the UI    (default: the RELEASE file
//                 that release bundles carry, else "1.0.0")
//   LOG_LEVEL     "info" or "debug"                         (default "info")
//   DATABASE_URL  postgres://user:password@host:5432/tasks  (unset = in memory)
//   CORS_ORIGIN   frontend address allowed to call the API  (unset = same origin only)
//   FRONTEND_DIR  folder with the built frontend            (default ../frontend/dist)
//
// The in-memory store needs no npm packages: `node server.js` just works.
// PostgreSQL needs `npm install` once (the `pg` package).

"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");

// Release bundles (see RELEASES.md) carry a RELEASE file next to server.js.
function bundledRelease() {
  try {
    return fs.readFileSync(path.join(__dirname, "RELEASE"), "utf8").trim();
  } catch {
    return "";
  }
}

const config = {
  port: Number(process.env.PORT || 3000),
  env: process.env.APP_ENV || "local",
  version: process.env.APP_VERSION || bundledRelease() || "1.0.0",
  logLevel: process.env.LOG_LEVEL || "info",
  databaseUrl: process.env.DATABASE_URL || "",
  corsOrigin: process.env.CORS_ORIGIN || "",
  frontendDir: path.resolve(process.env.FRONTEND_DIR || path.join(__dirname, "..", "frontend", "dist")),
};

// --- Logging: one JSON object per line, so CloudWatch Logs can search it later.
function log(level, message, fields = {}) {
  if (level === "debug" && config.logLevel !== "debug") return;
  console.log(JSON.stringify({ time: new Date().toISOString(), level, message, ...fields }));
}

// --- Storage. In memory, a restart forgets every task: that is the problem
// that later introduces a real database (stage 10) and Amazon RDS (stage 14).
function memoryStore() {
  const tasks = new Map();
  return {
    kind: "memory",
    async init() {},
    async ping() {},
    async list() {
      return [...tasks.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    },
    async create(title) {
      const task = { id: crypto.randomUUID(), title, done: false, createdAt: new Date().toISOString() };
      tasks.set(task.id, task);
      return task;
    },
    async update(id, changes) {
      const task = tasks.get(id);
      if (!task) return null;
      if (typeof changes.title === "string") task.title = changes.title;
      if (typeof changes.done === "boolean") task.done = changes.done;
      return task;
    },
    async remove(id) {
      return tasks.delete(id);
    },
  };
}

function postgresStore(url) {
  let Pool;
  try {
    ({ Pool } = require("pg"));
  } catch {
    throw new Error("DATABASE_URL is set but the pg package is missing: run `npm install` in app/api");
  }
  const pool = new Pool({ connectionString: url, max: 5 });
  const row = (r) => ({ id: r.id, title: r.title, done: r.done, createdAt: new Date(r.created_at).toISOString() });
  return {
    kind: "postgres",
    async init() {
      await pool.query(`CREATE TABLE IF NOT EXISTS tasks (
        id uuid PRIMARY KEY,
        title text NOT NULL,
        done boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now())`);
    },
    async ping() {
      await pool.query("SELECT 1");
    },
    async list() {
      return (await pool.query("SELECT * FROM tasks ORDER BY created_at")).rows.map(row);
    },
    async create(title) {
      const r = await pool.query("INSERT INTO tasks (id, title) VALUES ($1, $2) RETURNING *", [crypto.randomUUID(), title]);
      return row(r.rows[0]);
    },
    async update(id, changes) {
      const r = await pool.query(
        "UPDATE tasks SET title = COALESCE($2, title), done = COALESCE($3, done) WHERE id = $1 RETURNING *",
        [id, typeof changes.title === "string" ? changes.title : null, typeof changes.done === "boolean" ? changes.done : null]);
      return r.rows[0] ? row(r.rows[0]) : null;
    },
    async remove(id) {
      return (await pool.query("DELETE FROM tasks WHERE id = $1", [id])).rowCount > 0;
    },
    async close() {
      await pool.end();
    },
  };
}

const store = config.databaseUrl ? postgresStore(config.databaseUrl) : memoryStore();

// --- HTTP helpers
function send(res, status, body) {
  const data = status === 204 ? "" : JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) });
  res.end(data);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 10_000) reject(Object.assign(new Error("Body too large"), { status: 413 }));
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error("Body must be JSON"), { status: 400 }));
      }
    });
  });
}

function cleanTitle(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  return value.trim().slice(0, 200);
}

// Only the frontend's own address may call the API from a browser (stage 11).
function applyCors(req, res) {
  if (!config.corsOrigin) return;
  if (req.headers.origin === config.corsOrigin) {
    res.setHeader("Access-Control-Allow-Origin", config.corsOrigin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  }
}

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json",
};

const NOT_BUILT = `<!doctype html><meta charset="utf-8"><title>Thendral Tasks API</title>
<h1>Thendral Tasks API is running</h1>
<p>The frontend is not built yet. Run <code>npm install</code> and <code>npm run build</code> in <code>app/frontend</code>,
or open <a href="/api/info">/api/info</a>.</p>`;

function serveStatic(req, res) {
  let urlPath;
  try {
    urlPath = decodeURIComponent(req.url.split("?")[0]);
  } catch {
    return send(res, 400, { error: "Bad path" });
  }
  const file = path.normalize(path.join(config.frontendDir, urlPath === "/" ? "/index.html" : urlPath));
  if (!file.startsWith(config.frontendDir)) return send(res, 403, { error: "Forbidden" });
  fs.readFile(file, (error, data) => {
    if (error) {
      // Single-page app: unknown paths get index.html; no build at all gets a hint page.
      return fs.readFile(path.join(config.frontendDir, "index.html"), (e2, index) => {
        res.writeHead(200, { "Content-Type": TYPES[".html"] });
        res.end(e2 ? NOT_BUILT : index);
      });
    }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
    res.end(data);
  });
}

// --- Routes
async function route(req, res) {
  const url = new URL(req.url, "http://localhost");
  const match = url.pathname.match(/^\/api\/tasks\/([0-9a-f-]{36})$/);
  applyCors(req, res);
  if (req.method === "OPTIONS") return send(res, 204);

  // Health check: used by the load balancer, Auto Scaling, ECS and Kubernetes.
  if (req.method === "GET" && url.pathname === "/api/health") {
    try {
      await store.ping();
      return send(res, 200, { status: "ok" });
    } catch (error) {
      log("error", "health check failed", { error: error.message });
      return send(res, 503, { status: "unavailable" });
    }
  }
  // Which server answered? Useful once there are several behind a load balancer.
  if (req.method === "GET" && url.pathname === "/api/info") {
    return send(res, 200, { app: "Thendral Tasks", version: config.version, environment: config.env,
      host: os.hostname(), storage: store.kind, uptimeSeconds: Math.round(process.uptime()) });
  }
  if (url.pathname === "/api/tasks") {
    if (req.method === "GET") return send(res, 200, await store.list());
    if (req.method === "POST") {
      const title = cleanTitle((await readJson(req)).title);
      if (!title) return send(res, 400, { error: "title is required" });
      const task = await store.create(title);
      log("info", "task created", { taskId: task.id });
      return send(res, 201, task);
    }
  }
  if (match) {
    if (req.method === "PATCH") {
      const body = await readJson(req);
      const changes = { done: body.done };
      if (body.title !== undefined) {
        changes.title = cleanTitle(body.title);
        if (!changes.title) return send(res, 400, { error: "title cannot be empty" });
      }
      const task = await store.update(match[1], changes);
      return task ? send(res, 200, task) : send(res, 404, { error: "Task not found" });
    }
    if (req.method === "DELETE") {
      return (await store.remove(match[1])) ? send(res, 204) : send(res, 404, { error: "Task not found" });
    }
  }
  if (url.pathname.startsWith("/api/")) return send(res, 404, { error: "Not found" });
  if (req.method === "GET") return serveStatic(req, res);
  return send(res, 405, { error: "Method not allowed" });
}

const server = http.createServer(async (req, res) => {
  const started = Date.now();
  res.on("finish", () => log("debug", "request", { method: req.method, path: req.url, status: res.statusCode,
    ms: Date.now() - started }));
  try {
    await route(req, res);
  } catch (error) {
    log("error", "request failed", { path: req.url, error: error.message });
    if (!res.headersSent) send(res, error.status || 500, { error: error.status ? error.message : "Internal error" });
  }
});

store.init()
  .then(() => server.listen(config.port, () => {
    log("info", "Thendral Tasks started", { port: config.port, environment: config.env, version: config.version,
      storage: store.kind });
  }))
  .catch((error) => {
    log("error", "could not start", { error: error.message });
    process.exit(1);
  });

// Stop cleanly when systemd, Docker, ECS or Kubernetes asks the process to stop.
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    log("info", "shutting down", { signal });
    server.close(async () => {
      if (store.close) await store.close();
      process.exit(0);
    });
  });
}
