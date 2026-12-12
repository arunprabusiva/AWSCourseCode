// PostgreSQL tests. They run only when TEST_DATABASE_URL points at a database
// you can throw away (CI starts one; locally: see README). Otherwise skipped.
const { test, before, after } = require("node:test");
const assert = require("node:assert");
const { spawn } = require("node:child_process");
const path = require("node:path");

const url = process.env.TEST_DATABASE_URL;
const PORT = 3998;
const base = `http://127.0.0.1:${PORT}`;
let child;

function start() {
  const proc = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    env: { ...process.env, PORT: String(PORT), APP_ENV: "test", DATABASE_URL: url },
    stdio: ["ignore", "pipe", "inherit"],
  });
  return new Promise((resolve) => proc.stdout.once("data", () => resolve(proc)));
}
const stop = (proc) => new Promise((resolve) => { proc.once("exit", resolve); proc.kill("SIGTERM"); });

before(async () => { if (url) child = await start(); });
after(async () => { if (child) await stop(child); });

test("tasks survive a restart when stored in PostgreSQL", { skip: !url && "TEST_DATABASE_URL not set" }, async () => {
  const info = await (await fetch(`${base}/api/info`)).json();
  assert.equal(info.storage, "postgres");
  const task = await (await fetch(`${base}/api/tasks`, { method: "POST", body: JSON.stringify({ title: "Survive restarts" }) })).json();
  await stop(child);
  child = await start();
  const tasks = await (await fetch(`${base}/api/tasks`)).json();
  assert.ok(tasks.some((t) => t.id === task.id), "the task is still there after a restart");
  const done = await (await fetch(`${base}/api/tasks/${task.id}`, { method: "PATCH", body: JSON.stringify({ done: true }) })).json();
  assert.equal(done.done, true);
  assert.equal((await fetch(`${base}/api/tasks/${task.id}`, { method: "DELETE" })).status, 204);
});
