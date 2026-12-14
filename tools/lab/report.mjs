// Formatting of verify results (terminal) and review reports (Markdown).
import { createHash } from "node:crypto";

const useColor = () => process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, text) => (useColor() ? `\x1b[${code}m${text}\x1b[0m` : text);
const COLORS = { PASS: 32, FAIL: 31, WARN: 33, SKIP: 90 };

export function maskAccount(accountId) {
  return accountId ? `••••••${String(accountId).slice(-4)}` : "unknown";
}

export function summarise(results) {
  const count = (s) => results.filter((r) => r.status === s).length;
  return { passed: count("PASS"), failed: count("FAIL"), warnings: count("WARN"), skipped: count("SKIP"), total: results.length };
}

export function printResults({ heading, results, stage, breakfix }) {
  const lines = [heading];
  const width = Math.max(...results.map((r) => r.id.length), 10);
  for (const r of results) {
    lines.push(`  ${paint(COLORS[r.status], r.status.padEnd(4))}  ${r.id.padEnd(width)}  ${r.detail || r.title}`);
    if (r.status === "FAIL" || r.status === "WARN") {
      if (r.hint) lines.push(`        → ${r.hint}`);
      if (r.pageKey) lines.push(`        → Lesson page: ${r.pageKey}`);
    }
  }
  const s = summarise(results);
  const done = s.failed === 0;
  const what = breakfix ? "Incident" : `Stage ${stage}`;
  lines.push(
    `${s.passed} passed, ${s.failed} failed${s.warnings ? `, ${s.warnings} warning(s)` : ""}${s.skipped ? `, ${s.skipped} skipped` : ""}. ` +
      (done ? paint(32, `${what} complete.`) : `${what} not complete yet.`)
  );
  return lines.join("\n");
}

/** One table for `lab report all`: every stage with a lab check, its last result, or "not checked". */
export function summaryTable({ stages, state, config }) {
  const rows = stages.map(({ n, title }) => {
    const entry = state.stages[String(n).padStart(2, "0")];
    if (!entry?.results?.length) return `| ${n} | ${title} | not checked | |`;
    const s = summarise(entry.results);
    const mark = s.failed ? "needs work" : "complete";
    return `| ${n} | ${title} | ${s.passed}/${s.total} passed (${mark}) | ${entry.checkedAt || ""} |`;
  });
  const done = rows.filter((r) => r.includes("(complete)")).length;
  return [
    `# Thendral Tasks: lab summary`,
    "",
    `- Learner: ${config.learner || "not set (lab init --name)"}   Cohort: ${config.cohort}   Region: ${config.region}   Account: ${maskAccount(config.accountId)}`,
    `- ${done} of ${stages.length} stages with a lab check are complete.`,
    "",
    "| Stage | Title | Last result | Checked |",
    "|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}

export function markdownReport({ stage, title, config, entry, toolVersion, redactIp, breakfix }) {
  const results = (breakfix ? entry.breakfixResults : entry.results) || [];
  const s = summarise(results);
  const ip = entry.params?.myIp;
  const clean = (text) => (redactIp && ip ? String(text).split(ip).join("<my-ip>") : String(text));
  const lines = [
    `## Lab report: stage ${stage}${breakfix ? " incident" : ""} (${title})`,
    "",
    `- Learner: ${config.learner || "not set (lab init --name)"}   Cohort: ${config.cohort}`,
    `- Variant: ${entry.variant ? entry.variant + (entry.override ? " (override)" : "") : "none"}   Region: ${config.region}   Account: ${maskAccount(config.accountId)}`,
    breakfix && entry.scenario ? `- Scenario: ${entry.scenario}` : null,
    `- Checked: ${(breakfix ? entry.breakfixCheckedAt : entry.checkedAt) || "never"}   Tool: ${toolVersion}`,
    `- Result: ${s.passed}/${s.total} checks passed${s.failed ? `, ${s.failed} failed` : ""}`,
    "",
    "| Check | Result | Note |",
    "|---|---|---|",
    ...results.map((r) => `| ${r.id} | ${r.status} | ${clean(r.detail || "").replace(/\|/g, "\\|")} |`),
  ].filter((line) => line !== null);
  const body = lines.join("\n");
  const digest = createHash("sha256").update(body).digest("hex").slice(0, 8);
  return `${body}\n\n- Report digest: ${digest} (helps reviewers spot edited reports; it is not a security proof)\n`;
}
