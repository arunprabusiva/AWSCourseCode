// A release bundle's RELEASE file becomes the version shown by /api/info.
const { test } = require("node:test");
const assert = require("node:assert");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

async function infoFrom(dir, env) {
  const child = spawn(process.execPath, [path.join(dir, "server.js")], {
    env: { ...process.env, PORT: "3991", DATABASE_URL: "", APP_VERSION: "", FRONTEND_DIR: path.join(dir, "none"), ...env },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((resolve) => child.stdout.once("data", resolve));
  try {
    return await (await fetch("http://127.0.0.1:3991/api/info")).json();
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => child.once("exit", resolve));
  }
}

test("version comes from RELEASE, and APP_VERSION overrides it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tt-release-"));
  fs.copyFileSync(path.join(__dirname, "..", "server.js"), path.join(dir, "server.js"));
  fs.writeFileSync(path.join(dir, "RELEASE"), "v14.2\n");
  assert.equal((await infoFrom(dir, {})).version, "v14.2");
  assert.equal((await infoFrom(dir, { APP_VERSION: "3f2a1c9" })).version, "3f2a1c9");
  fs.rmSync(dir, { recursive: true, force: true });
});
