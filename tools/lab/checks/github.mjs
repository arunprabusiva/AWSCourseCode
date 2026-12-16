// Read-only look at the learner's public fork (stages 9, 12 and 24), without a GitHub sign-in.
// Which fork: `lab init --github <you>`, else the origin of the clone the lab tool runs from.
import { execFile } from "node:child_process";
import { pass, fail, skip } from "./common.mjs";
import { REPO_ROOT } from "../state.mjs";

export const COURSE_REPO = "arunprabusiva/AWSCourseCode";
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

/** "you", "you/repo" or a github.com URL as "owner/repo"; null when it is none of these. */
export function parseRepo(text) {
  const t = String(text || "").trim()
    .replace(/^(https?:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)/i, "")
    .replace(/\/$/, "").replace(/\.git$/, "");
  const m = t.match(/^([A-Za-z0-9-]+)(?:\/([A-Za-z0-9._-]+))?$/);
  return m ? `${m[1]}/${m[2] || "AWSCourseCode"}` : null;
}

function originUrl() {
  if (process.env.LAB_GIT_ORIGIN !== undefined) return Promise.resolve(process.env.LAB_GIT_ORIGIN);
  return new Promise((resolve) => {
    execFile("git", ["-C", REPO_ROOT, "remote", "get-url", "origin"], { windowsHide: true }, (error, stdout) => resolve(error ? "" : stdout.trim()));
  });
}

/** The learner's fork as "owner/repo", or null when the tool does not know it. */
export async function forkName(ctx) {
  if (!("fork" in ctx.memo)) {
    const url = ctx.config.github ? "" : await originUrl();
    const name = ctx.config.github || (/github\.com/i.test(url) ? parseRepo(url) : null);
    ctx.memo.fork = name && !same(name, COURSE_REPO) ? name : null;
  }
  return ctx.memo.fork;
}

export const unknownFork = (pageKey) =>
  fail("The lab tool does not know your fork: this clone comes from the course repository.", pageKey, "Tell it once: ./lab init --github <your GitHub name>. Then verify again.");

export const needsFork = () => skip("needs your fork");

/** The body of a public GitHub URL; null for 404. */
async function get(ctx, url) {
  const res = await ctx.http(url, { timeoutMs: 15000 });
  if (res.status === 404) return null;
  if (res.status === 403 || res.status === 429) throw new Error("GitHub has had too many requests from this network (it allows 60 an hour without signing in). Try again in an hour, or from another network.");
  if (!res.ok) throw new Error(`GitHub did not answer (${res.status || res.error}). Try again.`);
  return res.body;
}

/** GET api.github.com/repos/<fork><path> as JSON; null for 404. */
export async function forkApi(ctx, path = "") {
  const body = await get(ctx, `https://api.github.com/repos/${await forkName(ctx)}${path}`);
  return body === null ? null : JSON.parse(body);
}

/** A check that one file on the fork's main matches `pattern`: the change was merged, not typed on a server. */
export function forkFileCheck({ id, title, file, pattern, found, missing, pageKey, hint }) {
  return {
    id,
    title,
    run: async (ctx) => {
      const fork = await forkName(ctx);
      if (!fork) return unknownFork(pageKey);
      const text = await get(ctx, `https://raw.githubusercontent.com/${fork}/main/${file}`);
      if (text === null) return fail(`${file} is not on main in github.com/${fork}.`, pageKey, "Check the name of your fork (./lab init --github <you>) and that it is public, then Sync fork on GitHub.");
      return pattern.test(text) ? pass(found) : fail(missing, pageKey, hint);
    },
  };
}
