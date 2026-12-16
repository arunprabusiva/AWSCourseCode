#!/usr/bin/env node
// lab: the course lab helper. Zero npm dependencies; AWS calls go through
// the AWS CLI. See SPEC §8 (course workspace docs/SPEC.md) and README.md.
//
// Exit codes: 0 pass, 1 checks failed, 2 usage error, 3 AWS/auth error,
// 4 a safety guard refused.
import { CLEANUP_TYPES, revokeReferences, deleteSecurityGroup } from "./cleanup-types.mjs";
import { findLeftovers, HOURLY } from "./leftovers.mjs";
import { launchStackName, loadLaunch, stackStatus, failureReason, alreadyThere, planLaunch } from "./launch.mjs";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline/promises";
import { createAws, AwsError } from "./aws.mjs";
import {
  REPO_ROOT, loadConfig, saveConfig, loadState, saveState, stageState,
  findStage, listStages, checkpointFile,
} from "./state.mjs";
import { pickVariant, resolveParams, needsPlaceholder, myPublicIp } from "./variant.mjs";
import { printResults, markdownReport, summaryTable, maskAccount, summarise } from "./report.mjs";
import { httpGet, findVpc } from "./checks/common.mjs";
import { parseRepo, COURSE_REPO } from "./checks/github.mjs";

const EXIT = { OK: 0, FAILED: 1, USAGE: 2, AWS: 3, GUARD: 4 };

export class LabExit extends Error {
  constructor(code, message) {
    super(message);
    this.exitCode = code;
  }
}

let writer = (text) => process.stdout.write(text);
/** Tests redirect the tool's output; the CLI writes to stdout. */
export function setOutput(fn) {
  writer = fn || ((text) => process.stdout.write(text));
}
const out = (text = "") => writer(text + "\n");
const pad = (n) => String(n).padStart(2, "0");

export function toolVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")).version;
  } catch {
    return "dev";
  }
}

// ---------------------------------------------------------------- arguments

export function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const [name, inline] = arg.slice(2).split("=", 2);
      if (inline !== undefined) flags[name] = inline;
      else if (argv[i + 1] && !argv[i + 1].startsWith("--") && VALUE_FLAGS.has(name)) flags[name] = argv[++i];
      else flags[name] = true;
    } else positional.push(arg);
  }
  return { command: positional[0], args: positional.slice(1), flags };
}
const VALUE_FLAGS = new Set(["region", "profile", "cohort", "name", "github"]);

function stageNumber(value, { allowAll = false } = {}) {
  if (allowAll && value === "all") return "all";
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 28) throw new LabExit(EXIT.USAGE, `Give a stage number from 1 to 28 (you gave "${value ?? ""}").`);
  return n;
}

// ---------------------------------------------------------------- context

function requireConfig() {
  const config = loadConfig();
  if (!config) throw new LabExit(EXIT.USAGE, "Run `lab init` first: it records your AWS Region and account.");
  return config;
}

function awsFor(config) {
  return createAws({ region: config.region, profile: config.profile });
}

function requireStage(n) {
  const stage = findStage(n);
  if (!stage) throw new LabExit(EXIT.USAGE, `There is no lab for stage ${n} in this repository yet.`);
  return stage;
}

async function confirm(question, flags) {
  if (flags.yes) return true;
  if (!process.stdin.isTTY) throw new LabExit(EXIT.GUARD, "This command changes your AWS account. Run it in a terminal, or add --yes.");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`${question}\nType yes to continue: `);
  rl.close();
  return answer.trim().toLowerCase() === "yes";
}

function costBanner(costClass) {
  const text = {
    free: "Cost: free. These resources are not billed.",
    small: "Cost: small. One small EC2 instance is billed (or uses Free Tier credits) every hour it runs. Clean up as soon as you finish.",
    billable: "Cost: BILLABLE until you clean up. Check the service's pricing page for your Region. Clean up as soon as you finish.",
  }[costClass] || "Cost: check the lesson's cost note.";
  return costClass === "free" ? text : `!! ${text}`;
}

// ---------------------------------------------------------------- commands

async function cmdInit({ flags }) {
  const previous = loadConfig() || {};
  const github = flags.github ? parseRepo(flags.github) : previous.github || null;
  if (flags.github && (!github || github.toLowerCase() === COURSE_REPO.toLowerCase())) {
    throw new LabExit(EXIT.USAGE, "Give your own GitHub name, for example: lab init --github your-name (or your-name/repository). Stages 9, 12 and 24 check your fork.");
  }
  const profile = flags.profile || previous.profile || process.env.AWS_PROFILE || null;
  let region = flags.region || previous.region || process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION;
  const probe = createAws({ profile });
  if (!region) {
    try {
      region = await probe(["configure", "get", "region"], { json: false });
    } catch {
      region = "";
    }
  }
  if (!region) throw new LabExit(EXIT.USAGE, "No AWS Region set. Run: lab init --region <region>, for example eu-west-1 or ap-south-1.");

  const aws = createAws({ region, profile });
  const who = await aws(["sts", "get-caller-identity"]);
  if (/:root$/.test(who.Arn || "")) {
    throw new LabExit(EXIT.GUARD, "You are signed in as the account's root user. Sign in as your admin user (stage 2) and run lab init again. The root user is for a few account tasks only.");
  }
  const config = {
    region,
    profile,
    accountId: who.Account,
    callerArn: who.Arn,
    learner: flags.name || previous.learner || null,
    cohort: flags.cohort || previous.cohort || "self-paced",
    github,
    initialisedAt: new Date().toISOString(),
  };
  saveConfig(config);
  out(`Lab ready: account ${maskAccount(config.accountId)}, Region ${region}${profile ? `, profile ${profile}` : ""}, cohort ${config.cohort}.`);
  if (!config.learner) out("Tip: add your name for review reports: lab init --name \"Your Name\"");
  return EXIT.OK;
}

async function cmdDoctor() {
  const lines = [];
  let problems = 0;
  const row = (ok, label, detail) => {
    if (!ok) problems++;
    lines.push(`  ${ok ? "OK  " : "FIX "}  ${label}${detail ? `: ${detail}` : ""}`);
  };
  const major = Number(process.versions.node.split(".")[0]);
  row(major >= 20, "Node.js 20 or later", process.versions.node);
  const config = loadConfig();
  row(!!config, "lab init done", config ? `Region ${config.region}` : "run lab init");
  const aws = createAws(config ? { region: config.region, profile: config.profile } : {});
  try {
    const version = await aws(["--version"], { json: false });
    row(/aws-cli\/2\./.test(version), "AWS CLI v2", version.split(" ")[0]);
  } catch (e) {
    row(false, "AWS CLI v2", e.message);
  }
  try {
    const who = await aws(["sts", "get-caller-identity"]);
    row(!/:root$/.test(who.Arn), "Signed in, not as root", who.Arn.replace(/\d{12}/, (id) => maskAccount(id)));
    if (/:user\//.test(who.Arn)) lines.push("  NOTE  You use an IAM user. From stage 3 on, prefer IAM Identity Center (aws sso login): no long-term keys.");
    if (config && who.Account !== config.accountId) row(false, "Same account as lab init", "run lab init again");
    try {
      const budgets = await aws(["budgets", "describe-budgets", "--account-id", who.Account]);
      row((budgets.Budgets || []).length > 0, "A budget with an alert exists (stage 2)", `${(budgets.Budgets || []).length} budget(s)`);
    } catch (e) {
      row(false, "A budget exists (stage 2)", e.message);
    }
  } catch (e) {
    row(false, "AWS credentials", e.message);
  }
  out("Lab doctor");
  out(lines.join("\n"));
  out(problems ? `${problems} thing(s) to fix.` : "Everything looks ready.");
  return problems ? EXIT.FAILED : EXIT.OK;
}

function variantCard(n, stage, entry, config) {
  const lines = [
    `Lab · stage ${n} · ${stage.meta.title}`,
    `Account ${maskAccount(config.accountId)} · Region ${config.region}`,
  ];
  if (entry.variant) {
    const v = stage.variants.variants.find((x) => x.id === entry.variant);
    lines.push("", `Your variant: ${entry.variant}${entry.override ? " (override)" : ""}: ${v.summary}`);
    for (const line of v.card || []) lines.push(`  ${resolveParams(line, entry.params || {})}`);
  }
  if (stage.meta.summary) lines.push("", stage.meta.summary);
  lines.push("", `When you are done: lab verify ${n}`);
  return lines.join("\n");
}

async function cmdStart({ args, flags }) {
  const n = stageNumber(args[0]);
  const config = requireConfig();
  const stage = requireStage(n);
  const state = loadState();
  const entry = stageState(state, n);

  for (const previous of stage.meta.requires || []) {
    const prev = state.stages[pad(previous)];
    const ok = prev?.results && summarise(prev.results).failed === 0;
    if (!ok) {
      out(`Note: stage ${previous} has not passed lab verify on this machine. If you skipped it, run: lab checkpoint ${pad(previous)}`);
    }
  }

  if (stage.variants && (!entry.variant || flags["refresh-ip"])) {
    const chosen = entry.variant && flags["refresh-ip"]
      ? { ...stage.variants.variants.find((v) => v.id === entry.variant), override: entry.override }
      : pickVariant(stage.variants.variants, { accountId: config.accountId, stage: n, salt: config.cohort });
    const values = {};
    if (needsPlaceholder(chosen.params, "myip") || stage.meta.needsMyIp) values.myip = await myPublicIp();
    entry.variant = chosen.id;
    entry.override = chosen.override;
    entry.params = { ...resolveParams(chosen.params, values), ...(values.myip ? { myIp: values.myip } : {}) };
    entry.startedAt ??= new Date().toISOString();
    saveState(state);
  } else if (!stage.variants) {
    entry.startedAt ??= new Date().toISOString();
    if (stage.meta.needsMyIp && (!entry.params?.myIp || flags["refresh-ip"])) entry.params = { myIp: await myPublicIp() };
    saveState(state);
  }
  out(variantCard(n, stage, entry, config));
  if (loadLaunch(stage)) out(`No servers from the earlier stages? lab launch ${n} builds the starting point.`);
  return EXIT.OK;
}

async function cmdVariant({ args }) {
  const n = stageNumber(args[0]);
  const config = requireConfig();
  const stage = requireStage(n);
  const entry = loadState().stages[pad(n)];
  if (!entry) throw new LabExit(EXIT.USAGE, `Run lab start ${n} first.`);
  out(variantCard(n, stage, entry, config));
  return EXIT.OK;
}

async function loadChecks(stage) {
  const file = path.join(stage.dir, "verify.mjs");
  return import(pathToFileURL(file).href);
}

async function runChecks(list, ctx) {
  const results = [];
  for (const check of list) {
    let result;
    try {
      result = await check.run(ctx);
    } catch (error) {
      if (error instanceof AwsError && ["NoCredentials", "ExpiredToken", "NoCli"].includes(error.code)) throw error;
      result = { status: "FAIL", detail: error.message };
    }
    results.push({ id: check.id, title: check.title, ...result });
  }
  return results;
}

async function cmdVerify({ args, flags }) {
  const n = stageNumber(args[0]);
  const config = requireConfig();
  const stage = requireStage(n);
  const state = loadState();
  const entry = stageState(state, n);
  if (stage.variants && !entry.variant) throw new LabExit(EXIT.USAGE, `Run lab start ${n} first: it gives you your variant.`);
  const breakfix = !!flags.breakfix;
  if (breakfix && !entry.scenario) throw new LabExit(EXIT.USAGE, `No incident is running. Start one with: lab breakfix ${n}`);

  const module = await loadChecks(stage);
  const ctx = {
    aws: awsFor(config), config, stage: n, variant: entry.variant, params: entry.params || {},
    scenario: entry.scenario, outputs: entry.breakfixOutputs || {}, http: httpGet, memo: {},
  };
  const list = breakfix ? module.breakfixChecks(ctx) : module.default(ctx);
  const results = await runChecks(list, ctx);
  const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  if (breakfix) {
    entry.breakfixResults = results;
    entry.breakfixCheckedAt = now;
    if (summarise(results).failed === 0) {
      entry.solvedScenarios = [...new Set([...(entry.solvedScenarios || []), entry.scenario])];
    }
  } else {
    entry.results = results;
    entry.checkedAt = now;
  }
  saveState(state);

  const heading = `Lab · stage ${n} · ${stage.meta.title}${breakfix ? ` · incident ${entry.scenario}` : ""}` +
    `${entry.variant ? ` · variant ${entry.variant}` : ""} · ${config.region}`;
  out(printResults({ heading, results, stage: n, breakfix }));
  if (breakfix) out(`Clean up the incident now: lab cleanup ${n} --breakfix`);
  return summarise(results).failed ? EXIT.FAILED : EXIT.OK;
}

async function cmdReport({ args, flags }) {
  const target = stageNumber(args[0], { allowAll: true });
  const config = requireConfig();
  const state = loadState();
  const numbers = target === "all" ? Object.keys(state.stages).map(Number).sort((a, b) => a - b) : [target];
  const parts = [];
  for (const n of numbers) {
    const stage = findStage(n);
    const entry = state.stages[pad(n)];
    if (!stage || !entry) {
      if (target !== "all") throw new LabExit(EXIT.USAGE, `No results for stage ${n} yet. Run lab verify ${n}.`);
      continue;
    }
    const breakfix = !!flags.breakfix;
    if ((breakfix ? entry.breakfixResults : entry.results)?.length) {
      parts.push(markdownReport({ stage: n, title: stage.meta.title, config, entry, toolVersion: toolVersion(), redactIp: !!flags["redact-ip"], breakfix }));
    } else if (target !== "all") {
      throw new LabExit(EXIT.USAGE, `No ${breakfix ? "incident " : ""}results for stage ${n} yet. Run lab verify ${n}${breakfix ? " --breakfix" : ""}.`);
    }
  }
  if (target === "all" && !flags.breakfix) {
    const stages = listStages().map((n) => ({ n, title: findStage(n)?.meta.title })).filter((s) => s.title);
    parts.unshift(summaryTable({ stages, state, config }));
  }
  out(parts.join("\n"));
  return EXIT.OK;
}

// ---------------------------------------------------------------- guards and stacks

async function guards(aws, config, flags) {
  const budgets = await aws(["budgets", "describe-budgets", "--account-id", config.accountId]).catch((e) => {
    throw new LabExit(EXIT.GUARD, `Could not check your budgets (${e.message}). Stage 2 sets one up; the lab creates nothing without it.`);
  });
  if (!(budgets.Budgets || []).length) {
    throw new LabExit(EXIT.GUARD, "No AWS Budget found. Create a budget with an email alert first (stage 2). The lab creates nothing billable without one.");
  }
  if (!flags["allow-parallel"]) {
    const running = (await liveStacks(aws)).filter((s) => /^tt-s\d\d-breakfix$/.test(s.StackName));
    if (running.length) {
      throw new LabExit(EXIT.GUARD, `An incident stack is still running (${running.map((s) => s.StackName).join(", ")}). Clean it up first, or add --allow-parallel.`);
    }
  }
}

const LIVE = ["CREATE_COMPLETE", "UPDATE_COMPLETE", "UPDATE_ROLLBACK_COMPLETE", "ROLLBACK_COMPLETE", "CREATE_FAILED", "DELETE_FAILED", "IMPORT_COMPLETE"];

async function liveStacks(aws) {
  const result = await aws(["cloudformation", "list-stacks", "--stack-status-filter", ...LIVE]);
  return (result.StackSummaries || []).filter((s) => s.StackName.startsWith("tt-"));
}

async function deployStack(aws, { name, file, params, tags, capabilities, minutes = "1–5 minutes" }) {
  const args = [
    "cloudformation", "deploy", "--stack-name", name, "--template-file", file,
    "--no-fail-on-empty-changeset",
    "--tags", ...Object.entries(tags).map(([k, v]) => `${k}=${v}`),
  ];
  const overrides = Object.entries(params || {}).map(([k, v]) => `${k}=${v}`);
  if (overrides.length) args.push("--parameter-overrides", ...overrides);
  if (capabilities) args.push("--capabilities", ...capabilities);
  out(`Creating stack ${name}. This usually takes ${minutes}…`);
  await aws(args, { json: false, timeoutMs: 30 * 60 * 1000 });
  const described = await aws(["cloudformation", "describe-stacks", "--stack-name", name]);
  const outputs = Object.fromEntries((described.Stacks?.[0]?.Outputs || []).map((o) => [o.OutputKey, o.OutputValue]));
  return outputs;
}

async function deleteStack(aws, name) {
  out(`Deleting stack ${name}…`);
  await aws(["cloudformation", "delete-stack", "--stack-name", name], { json: false });
  await aws(["cloudformation", "wait", "stack-delete-complete", "--stack-name", name], { json: false, timeoutMs: 60 * 60 * 1000 });
  out(`  deleted ${name}`);
}

async function cmdCheckpoint({ args, flags }) {
  const name = `after-stage-${pad(stageNumber(args[0]))}`;
  const config = requireConfig();
  const file = checkpointFile(name);
  if (!fs.existsSync(file)) throw new LabExit(EXIT.USAGE, `There is no checkpoint ${name} yet.`);
  const index = JSON.parse(fs.readFileSync(path.join(path.dirname(file), "checkpoints.json"), "utf8"));
  const meta = index[name];
  const aws = awsFor(config);
  await guards(aws, config, { ...flags, "allow-parallel": true });
  out(`Checkpoint ${name}: ${meta.description}`);
  out(`It creates: ${meta.creates.join(", ")}`);
  out(costBanner(meta.costClass));
  if (!(await confirm(`Create stack tt-checkpoint in ${config.region}?`, flags))) return EXIT.GUARD;
  const params = {};
  if ((meta.params || []).includes("MyIpCidr")) params.MyIpCidr = `${await myPublicIp()}/32`;
  const outputs = await deployStack(aws, {
    name: "tt-checkpoint", file, params,
    tags: { Project: "ThendralTasks", Stage: "checkpoint", ManagedBy: "lab", Checkpoint: name },
  });
  const state = loadState();
  state.checkpoint = { name, outputs, at: new Date().toISOString() };
  saveState(state);
  out(`Done. You can start stage ${Number(args[0]) + 1}: lab start ${Number(args[0]) + 1}`);
  return EXIT.OK;
}

// ---------------------------------------------------------------- launch and end

const launchable = () => listStages().filter((n) => loadLaunch(findStage(n)));

function requireLaunch(n) {
  const stage = requireStage(n);
  const launch = loadLaunch(stage);
  if (!launch) throw new LabExit(EXIT.USAGE, `Stage ${n} has no ready-made starting point. These stages do: ${launchable().join(", ") || "none yet"}.`);
  return { stage, launch };
}

async function cmdLaunch({ args, flags }) {
  const n = stageNumber(args[0]);
  const config = requireConfig();
  const { stage, launch } = requireLaunch(n);
  const aws = awsFor(config);
  const name = launchStackName(n);
  await guards(aws, config, flags);

  const status = await stackStatus(aws, name);
  if (/^(CREATE|UPDATE|UPDATE_ROLLBACK)_COMPLETE$/.test(status || "")) {
    out(`Your stage ${n} lab is already running (stack ${name}). Continue with the lab page, or finish with: lab end ${n}`);
    return EXIT.OK;
  }
  if (/_IN_PROGRESS$/.test(status || "")) {
    throw new LabExit(EXIT.GUARD, `Stack ${name} is still working (${status}). Wait a few minutes, then run this again.`);
  }
  if (status === "DELETE_FAILED" || status === "ROLLBACK_FAILED") {
    throw new LabExit(EXIT.GUARD, `An earlier clean-up of ${name} did not finish (${status}). Run lab end ${n} first.`);
  }
  const existing = await alreadyThere(aws, launch);
  if (existing.length) {
    const wanted = [...(launch.servers || []), ...(launch.databases || [])];
    if (existing.length === wanted.length) {
      out(`You already have ${existing.map((e) => e.text).join(" and ")} from the earlier stages, so there is nothing to launch. Start them if they are stopped, then go on with the lab page.`);
      return EXIT.OK;
    }
    throw new LabExit(EXIT.GUARD, `You already have ${existing.map((e) => e.text).join(" and ")}, but not the rest. The lab does not change or replace your own resources. Either rebuild the missing part by hand (stages 7 to 14), or delete what is left (lab cleanup 7 for the server, lab cleanup 14 for the database) and run lab launch ${n} again.`);
  }
  const plan = await planLaunch(aws);
  if (plan.problem) throw new LabExit(EXIT.GUARD, plan.problem);

  out(`Lab · stage ${n} · ${stage.meta.title}`);
  out(`Builds your starting point: ${launch.summary}`);
  if (!plan.params.VpcId) out("It also creates tt-vpc with its subnets, tt-web-sg and tt-db-sg, because you have none in this Region.");
  if (plan.reuses.length) out(`It uses ${plan.reuses.join(", and ")}.`);
  out("The rest of the stage is yours to build.");
  out(`!! Cost: ${launch.cost}. It stops when you run: lab end ${n}`);
  if (!(await confirm(`Create stack ${name} in ${config.region}? It takes ${launch.minutes}.`, flags))) return EXIT.GUARD;
  if (status) await deleteStack(aws, name); // left over from a launch that failed

  let outputs;
  try {
    outputs = await deployStack(aws, {
      name, file: launch.file, params: plan.params, capabilities: ["CAPABILITY_NAMED_IAM"], minutes: launch.minutes,
      tags: { Project: "ThendralTasks", Stage: `${pad(n)}-lab`, ManagedBy: "lab" },
    });
  } catch (error) {
    if (!(error instanceof AwsError)) throw error;
    const reason = await failureReason(aws, name);
    out(`The lab could not start. ${reason || error.message}`);
    out(`Remove what was created with: lab end ${n}. Then run lab launch ${n} again.`);
    return EXIT.AWS;
  }
  const state = loadState();
  stageState(state, n).launchedAt = new Date().toISOString();
  saveState(state);
  out("");
  out("Your lab is ready.");
  if (outputs.AppUrl) out(`  The app: ${outputs.AppUrl}`);
  out(`Follow the lab page, then check your work: lab verify ${n}`);
  out(`When you stop, even for today: lab end ${n}. Closing the browser does not stop the cost.`);
  return EXIT.OK;
}

async function cmdEnd({ args, flags }) {
  const n = stageNumber(args[0]);
  const config = requireConfig();
  const { stage } = requireLaunch(n);
  const aws = awsFor(config);
  const name = launchStackName(n);
  const status = await stackStatus(aws, name);
  if (!status) {
    out(`No stage ${n} lab is running in ${config.region} (no stack ${name}).`);
    out(`If you built the stage on your own servers, use lab cleanup ${n}. To see what is still there: lab leftovers`);
    return EXIT.OK;
  }
  if (/_IN_PROGRESS$/.test(status) && status !== "DELETE_IN_PROGRESS") {
    throw new LabExit(EXIT.GUARD, `Stack ${name} is still working (${status}). Wait a few minutes, then run this again.`);
  }
  // Later stages build on this one; their resources would block the deletion half-way.
  const later = [];
  const next = findStage(n + 1);
  if (next) later.push(...(await findLeftovers(aws, [{ n: n + 1, stage: next }])));
  if (later.length) {
    throw new LabExit(EXIT.GUARD, `Stage ${n + 1} still uses this lab: ${later.map((f) => f.what).join(", ")}. Run lab cleanup ${n + 1} first, then lab end ${n}.`);
  }

  out(`This ends the stage ${n} lab and deletes, for good:`);
  for (const item of describeCleanup(stage)) out(`  what you built: ${item}`);
  out(`  the starting point: stack ${name}, with its servers and its database, and all tasks in it`);
  if (!(await confirm("Delete them?", flags))) return EXIT.GUARD;

  const problems = await cleanupHandMade(aws, stage, n);
  if (problems.length) {
    out("Some of what you built could not be deleted, so the starting point is still there too:");
    for (const p of problems) out(`  - ${p}`);
    out(`Fix these in the console, then run lab end ${n} again. Until then it still costs money.`);
    return EXIT.FAILED;
  }
  try {
    await deleteStack(aws, name);
  } catch (error) {
    if (!(error instanceof AwsError)) throw error;
    const reason = await failureReason(aws, name);
    out(`Stack ${name} was not fully deleted. ${reason || error.message}`);
    out(`Something you added by hand probably still uses it. Delete that in the console, then run lab end ${n} again. Until then it may still cost money.`);
    return EXIT.FAILED;
  }
  const state = loadState();
  delete stageState(state, n).launchedAt;
  saveState(state);
  out("");
  // The lab is gone by now, so a survey that fails must not look like a failed clean-up.
  const left = await findLeftovers(aws, listStages().reverse().map((k) => ({ n: k, stage: findStage(k) }))).catch(() => null);
  const hourly = (left || []).filter((f) => f.billing === HOURLY);
  if (!left) {
    out("Lab ended. The check for other course resources did not finish, so run: lab leftovers");
  } else if (hourly.length) {
    out("The lab is gone. These other course resources still cost money every hour:");
    for (const f of hourly) out(`  stage ${pad(f.stage)}  ${f.what}`);
  } else {
    out("Lab ended. No course resource that bills by the hour is left in this Region.");
  }
  if (await findVpc(aws).catch(() => null)) out("Your own tt-vpc is still there (it is free). For your own servers again, add HTTP 80 from 0.0.0.0/0 back to tt-web-sg if you removed it.");
  out("To see everything that is left, free resources included: lab leftovers");
  return EXIT.OK;
}

async function cmdBreakfix({ args, flags }) {
  const n = stageNumber(args[0]);
  const config = requireConfig();
  const stage = requireStage(n);
  if (!stage.scenarios) throw new LabExit(EXIT.USAGE, `Stage ${n} has no incident lab.`);
  const state = loadState();
  const entry = stageState(state, n);
  const variant = entry.variant || "A";
  const order = stage.scenarios.order[variant] || stage.scenarios.order.A;
  const requested = args[1];
  const scenarioId = requested || order.find((id) => !(entry.solvedScenarios || []).includes(id)) || order[0];
  const scenario = stage.scenarios.scenarios[scenarioId];
  if (!scenario) throw new LabExit(EXIT.USAGE, `Unknown incident "${scenarioId}". Choose one of: ${Object.keys(stage.scenarios.scenarios).join(", ")}`);

  const aws = awsFor(config);
  await guards(aws, config, flags);
  out(`Incident lab for stage ${n}. It builds a separate, small test setup in your account and breaks it.`);
  out("Your real Thendral Tasks resources are not changed.");
  out(costBanner(scenario.costClass));
  if (!(await confirm(`Create stack tt-s${pad(n)}-breakfix in ${config.region}?`, flags))) return EXIT.GUARD;

  const myIp = await myPublicIp();
  const values = { MyIpCidr: `${myIp}/32`, WrongCidr: `${typoIp(myIp)}/32` };
  const params = Object.fromEntries((scenario.params || []).map((p) => [p, values[p]]));
  const outputs = await deployStack(aws, {
    name: `tt-s${pad(n)}-breakfix`,
    file: path.join(stage.dir, "breakfix", scenario.template),
    params,
    tags: { Project: "ThendralTasks", Stage: `${pad(n)}-breakfix`, ManagedBy: "lab" },
  });
  entry.scenario = scenarioId;
  entry.breakfixOutputs = { ...outputs, myIp };
  entry.breakfixResults = [];
  saveState(state);
  out("");
  out(`TICKET: ${scenario.ticket}`);
  for (const [k, v] of Object.entries(outputs)) out(`  ${k}: ${v}`);
  out("");
  out(`Investigate with the lesson page (${stage.meta.breakfixKey}), fix it, then run: lab verify ${n} --breakfix`);
  return EXIT.OK;
}

/** A plausible typo of an IPv4 address: the third number is off by one. */
export function typoIp(ip) {
  const parts = ip.split(".").map(Number);
  parts[2] = parts[2] === 255 ? 254 : parts[2] + 1;
  return parts.join(".");
}

/** A VPC the learner built by hand (not one a lab stack owns), with its subnets,
 *  route tables and internet gateway. Anything still running inside it (instances,
 *  security groups of later stages) makes AWS refuse; that is reported, not forced. */
async function cleanupVpc(aws, name) {
  const problems = [];
  const vpcs = await aws(["ec2", "describe-vpcs", "--filters", `Name=tag:Name,Values=${name}`]);
  for (const vpc of vpcs.Vpcs || []) {
    if ((vpc.Tags || []).some((t) => t.Key === "aws:cloudformation:stack-name")) continue; // a stack owns it
    const id = vpc.VpcId;
    const step = async (label, args) => {
      try {
        await aws(args, { json: false });
        out(`  deleted ${label}`);
      } catch (e) {
        problems.push(`${label}: ${e.message}`);
      }
    };
    const igws = await aws(["ec2", "describe-internet-gateways", "--filters", `Name=attachment.vpc-id,Values=${id}`]);
    for (const igw of igws.InternetGateways || []) {
      await step(`internet gateway attachment ${igw.InternetGatewayId}`, ["ec2", "detach-internet-gateway", "--internet-gateway-id", igw.InternetGatewayId, "--vpc-id", id]);
      await step(`internet gateway ${igw.InternetGatewayId}`, ["ec2", "delete-internet-gateway", "--internet-gateway-id", igw.InternetGatewayId]);
    }
    const subnets = await aws(["ec2", "describe-subnets", "--filters", `Name=vpc-id,Values=${id}`]);
    for (const sn of subnets.Subnets || []) await step(`subnet ${sn.SubnetId}`, ["ec2", "delete-subnet", "--subnet-id", sn.SubnetId]);
    const tables = await aws(["ec2", "describe-route-tables", "--filters", `Name=vpc-id,Values=${id}`]);
    for (const rt of tables.RouteTables || []) {
      if ((rt.Associations || []).some((a) => a.Main)) continue; // the main table goes with the VPC
      await step(`route table ${rt.RouteTableId}`, ["ec2", "delete-route-table", "--route-table-id", rt.RouteTableId]);
    }
    await step(`VPC ${name} (${id})`, ["ec2", "delete-vpc", "--vpc-id", id]);
  }
  return problems;
}

/** Terminate the course's instances by Name tag, and wait so later steps (security groups) can go. */
async function cleanupInstances(aws, names) {
  const problems = [];
  const found = await aws([
    "ec2", "describe-instances",
    "--filters", `Name=tag:Name,Values=${names.join(",")}`, "Name=instance-state-name,Values=pending,running,stopping,stopped",
  ]);
  const ids = (found.Reservations || []).flatMap((r) => r.Instances || []).map((i) => i.InstanceId);
  if (!ids.length) return problems;
  try {
    await aws(["ec2", "terminate-instances", "--instance-ids", ...ids], { json: false });
    out(`  terminating ${ids.join(", ")}`);
    await aws(["ec2", "wait", "instance-terminated", "--instance-ids", ...ids], { json: false, timeoutMs: 600000 });
    out(`  terminated ${names.join(", ")}`);
  } catch (e) {
    problems.push(`instances ${ids.join(", ")}: ${e.message}`);
  }
  return problems;
}

async function cleanupHandMade(aws, stage, n) {
  const problems = [];
  for (const step of stage.cleanup?.steps || []) {
    if (step.type === "vpc") {
      problems.push(...(await cleanupVpc(aws, step.name)));
      continue;
    }
    if (step.type === "instances") {
      problems.push(...(await cleanupInstances(aws, step.names)));
      continue;
    }
    if (CLEANUP_TYPES[step.type]) {
      problems.push(...(await CLEANUP_TYPES[step.type].run(aws, step, out)));
      continue;
    }
    if (step.type !== "securityGroups") continue;
    const vpcs = await aws(["ec2", "describe-vpcs", "--filters", `Name=tag:Name,Values=${step.vpc}`]);
    for (const vpc of vpcs.Vpcs || []) {
      for (const name of step.names) {
        const found = await aws(["ec2", "describe-security-groups", "--filters", `Name=vpc-id,Values=${vpc.VpcId}`, `Name=group-name,Values=${name}`]);
        for (const sg of found.SecurityGroups || []) {
          try {
            if (step.revokeReferences) await revokeReferences(aws, vpc.VpcId, sg.GroupId, out);
            await deleteSecurityGroup(aws, sg.GroupId, out);
            out(`  deleted security group ${name} (${sg.GroupId})`);
          } catch (e) {
            problems.push(`${name} (${sg.GroupId}): ${e.message}`);
          }
        }
      }
    }
  }
  return problems;
}

function describeCleanup(stage) {
  const items = [];
  for (const step of stage.cleanup?.steps || []) {
    if (step.type === "securityGroups") items.push(`security groups ${step.names.join(", ")} in ${step.vpc}`);
    if (step.type === "instances") items.push(`instances ${step.names.join(", ")} (terminated: their disks are deleted)`);
    if (CLEANUP_TYPES[step.type]) items.push(CLEANUP_TYPES[step.type].describe(step));
    if (step.type === "vpc") items.push(`VPC ${step.name} with its subnets, route tables and internet gateway (if you built it by hand)`);
  }
  return items;
}

async function cmdCleanup({ args, flags }) {
  const config = requireConfig();
  const aws = awsFor(config);
  const state = loadState();

  if (flags.all) {
    const stacks = await liveStacks(aws);
    const stageNumbers = listStages().reverse();
    out("This deletes everything the course labs created in " + config.region + ":");
    for (const n of stageNumbers) {
      const items = describeCleanup(findStage(n));
      if (items.length) out(`  stage ${n}: ${items.join("; ")}`);
    }
    for (const s of stacks) out(`  stack ${s.StackName}`);
    if (!(await confirm("Delete all of it? This cannot be undone.", flags))) return EXIT.GUARD;
    const problems = [];
    // Incident stacks first, then hand-made resources (newest stage first), then other stacks, checkpoint last.
    for (const s of stacks.filter((s) => /-breakfix$/.test(s.StackName))) await deleteStack(aws, s.StackName);
    for (const n of stageNumbers) {
      problems.push(...(await cleanupHandMade(aws, findStage(n), n)));
      // A launched lab may live in the learner's own VPC, so it goes before the older stages do.
      const lab = stacks.findIndex((s) => s.StackName === launchStackName(n));
      if (lab >= 0) await deleteStack(aws, stacks.splice(lab, 1)[0].StackName);
    }
    // Listed again: a stage's own clean-up may have deleted its stack already.
    const rest = (await liveStacks(aws)).filter((s) => !/-breakfix$/.test(s.StackName) && s.StackName !== "tt-checkpoint");
    for (const s of rest) await deleteStack(aws, s.StackName);
    if (stacks.some((s) => s.StackName === "tt-checkpoint")) await deleteStack(aws, "tt-checkpoint");
    delete state.checkpoint;
    for (const entry of Object.values(state.stages)) delete entry.scenario;
    saveState(state);
    return finishCleanup(aws, problems);
  }

  const n = stageNumber(args[0]);
  const stage = requireStage(n);
  const entry = stageState(state, n);
  if (flags.breakfix) {
    const name = `tt-s${pad(n)}-breakfix`;
    if (!(await confirm(`Delete the incident stack ${name}?`, flags))) return EXIT.GUARD;
    await deleteStack(aws, name);
    delete entry.scenario;
    delete entry.breakfixOutputs;
    saveState(state);
    return EXIT.OK;
  }
  const items = describeCleanup(stage);
  if (!items.length) {
    out(`Stage ${n} created nothing that needs cleaning up on its own. Use lab cleanup --all at the end of the course.`);
    return EXIT.OK;
  }
  out(`Only clean up if you are stopping here: stage ${n + 1} builds on these.`);
  out(`This deletes: ${items.join("; ")}`);
  if (!(await confirm("Delete them?", flags))) return EXIT.GUARD;
  const problems = await cleanupHandMade(aws, stage, n);
  return finishCleanup(aws, problems);
}

async function finishCleanup(aws, problems) {
  if (problems.length) {
    out("Some resources could not be deleted (often because something still uses them):");
    for (const p of problems) out(`  - ${p}`);
    return EXIT.FAILED;
  }
  out("Cleanup finished. Check for leftovers any time with: lab leftovers");
  return EXIT.OK;
}

async function cmdLeftovers() {
  const config = requireConfig();
  const aws = awsFor(config);
  const result = await aws(["resourcegroupstaggingapi", "get-resources", "--tag-filters", "Key=Project,Values=ThendralTasks"]);
  const arns = (result.ResourceTagMappingList || []).map((r) => r.ResourceARN);
  const stacks = await liveStacks(aws);
  const stages = listStages().reverse().map((n) => ({ n, stage: findStage(n) })).filter((x) => x.stage);
  const named = await findLeftovers(aws, stages);
  if (!arns.length && !stacks.length && !named.length) {
    out(`No course resources found in ${config.region}.`);
    return EXIT.OK;
  }
  out(`Course resources still in ${config.region}:`);
  for (const s of stacks) out(`  stack     ${s.StackName} (${s.StackStatus})`);
  const money = (n) => (n < 0.1 ? `$${(Math.round(n * 1000) / 1000).toFixed(3)}` : `$${(Math.round(n * 100) / 100).toFixed(2)}`);
  for (const f of named) out(`  stage ${pad(f.stage)}  ${f.what}  [${f.billing}${f.perHour ? `, about ${money(f.perHour)} an hour` : ""}]`);
  for (const arn of arns) out(`  tagged    ${arn.replace(/:\d{12}:/, `:${maskAccount(config.accountId)}:`)}`);
  const hourly = named.filter((f) => f.billing === HOURLY);
  if (hourly.length) {
    const known = hourly.filter((f) => f.perHour).reduce((a, f) => a + f.perHour, 0);
    const some = hourly.some((f) => !f.perHour) ? " for the ones with an estimate" : "";
    const estimate = known ? ` About ${money(known)} an hour (${money(known * 24 * 30)} a month)${some}: rough us-east-1 On-Demand prices, before storage and data transfer.` : "";
    out(`${hourly.length} of these cost money every hour.${estimate}`);
    out("Remove them with: lab cleanup <stage>, or lab cleanup --all");
  }
  out("Recently deleted resources can show here for a short while. Things you named differently from the course do not show.");
  return EXIT.FAILED;
}

const HELP = `lab: course lab helper (${"version"})

  lab init [--region R] [--profile P] [--cohort C] [--name "Your Name"] [--github you]
  lab doctor                     check your tools, sign-in and budget
  lab start NN [--refresh-ip]    start stage NN and show your variant card
  lab variant NN                 show your variant card again
  lab verify NN [--breakfix]     check your work (read-only)
  lab report NN|all [--breakfix] [--redact-ip]   Markdown report for reviews
  lab launch NN                  build the starting point of stage NN's lab   (creates resources)
  lab end NN                     delete that lab, your part included          (deletes resources)
  lab checkpoint NN              build everything up to the end of stage NN   (creates resources)
  lab breakfix NN [incident]     start an incident lab                        (creates resources)
  lab cleanup NN [--breakfix]    delete what stage NN created                 (deletes resources)
  lab cleanup --all              delete everything the labs created           (deletes resources)
  lab leftovers                  list course resources still in the account, by name and by tag, with how each is billed
  lab version

Commands that create or delete resources ask first; --yes skips the question.`;

const COMMANDS = {
  init: cmdInit, doctor: cmdDoctor, start: cmdStart, variant: cmdVariant, verify: cmdVerify,
  report: cmdReport, checkpoint: cmdCheckpoint, breakfix: cmdBreakfix, cleanup: cmdCleanup,
  leftovers: cmdLeftovers, launch: cmdLaunch, end: cmdEnd,
};

export async function main(argv) {
  const parsed = parseArgs(argv);
  if (!parsed.command || parsed.command === "help" || parsed.flags.help) {
    out(HELP.replace("version", toolVersion()));
    return EXIT.OK;
  }
  if (parsed.command === "version") {
    out(`lab ${toolVersion()}`);
    return EXIT.OK;
  }
  const handler = COMMANDS[parsed.command];
  if (!handler) {
    out(`Unknown command "${parsed.command}". Run lab help.`);
    return EXIT.USAGE;
  }
  try {
    return await handler(parsed);
  } catch (error) {
    if (error instanceof LabExit) {
      out(error.message);
      return error.exitCode;
    }
    if (error instanceof AwsError) {
      const hint = {
        NoCredentials: "You are not signed in to AWS. In CloudShell this cannot happen; locally run: aws sso login",
        ExpiredToken: "Your AWS sign-in has expired. Run: aws sso login",
        AccessDenied: "Your AWS identity is not allowed to do this. Use your admin user from stage 2.",
        UnauthorizedOperation: "Your AWS identity is not allowed to do this. Use your admin user from stage 2.",
        NoCli: "Install AWS CLI v2, or run the lab in AWS CloudShell.",
      }[error.code];
      out(`AWS error: ${error.message}`);
      if (hint) out(hint);
      return EXIT.AWS;
    }
    throw error;
  }
}

const invokedDirectly = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
