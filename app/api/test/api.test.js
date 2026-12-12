// Smoke tests for the API. Run with: npm test (Node.js 20+, no dependencies).
const { test, before, after } = require("node:test");
const assert = require("node:assert");
const { spawn } = require("node:child_process");
const path = require("node:path");

const PORT = 3999;
const base = `http://127.0.0.1:${PORT}`;
let child;

before(async () => {
  child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    env: { ...process.env, PORT: String(PORT), APP_ENV: "test", CORS_ORIGIN: "http://web.example", FRONTEND_DIR: path.join(__dirname, "no-build"), DATABASE_URL: "" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((resolve) => child.stdout.once("data", resolve));
});

after(() => child.kill("SIGTERM"));

test("health check answers ok", async () => {
  const response = await fetch(`${base}/api/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });
});

test("info reports environment and storage", async () => {
  const info = await (await fetch(`${base}/api/info`)).json();
  assert.equal(info.environment, "test");
  assert.equal(info.storage, "memory");
});

test("create, complete, and delete a task", async () => {
  const created = await fetch(`${base}/api/tasks`, { method: "POST", body: JSON.stringify({ title: "Launch EC2" }) });
  assert.equal(created.status, 201);
  const task = await created.json();
  const patched = await (await fetch(`${base}/api/tasks/${task.id}`, { method: "PATCH", body: JSON.stringify({ done: true }) })).json();
  assert.equal(patched.done, true);
  assert.equal((await fetch(`${base}/api/tasks/${task.id}`, { method: "DELETE" })).status, 204);
  assert.equal((await fetch(`${base}/api/tasks/${task.id}`, { method: "DELETE" })).status, 404);
});

test("rejects an empty title", async () => {
  const response = await fetch(`${base}/api/tasks`, { method: "POST", body: JSON.stringify({ title: "  " }) });
  assert.equal(response.status, 400);
});

test("serves a hint page when the frontend is not built", async () => {
  const response = await fetch(`${base}/`);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Thendral Tasks API is running/);
});

test("allows only the configured frontend origin (CORS)", async () => {
  const ok = await fetch(`${base}/api/tasks`, { headers: { Origin: "http://web.example" } });
  assert.equal(ok.headers.get("access-control-allow-origin"), "http://web.example");
  const other = await fetch(`${base}/api/tasks`, { headers: { Origin: "http://evil.example" } });
  assert.equal(other.headers.get("access-control-allow-origin"), null);
});

test("unknown API paths and tasks return 404", async () => {
  assert.equal((await fetch(`${base}/api/nope`)).status, 404);
  const missing = await fetch(`${base}/api/tasks/00000000-0000-0000-0000-000000000000`, { method: "PATCH", body: "{}" });
  assert.equal(missing.status, 404);
});
