// Stage 19 checks: the weekly export runs on a schedule, writes to a private bucket, and alarms on errors.
// Read-only: lambda, scheduler, iam, s3api and cloudwatch calls.
import { pass, fail, skip, warn, orNull, inlinePolicies, tooWide } from "../../tools/lab/checks/common.mjs";

const PAGE = { lambda: "module-14-lambda", triggers: "s19-triggers", console: "s19-console-tour", lab: "s19-lab", wrong: "s19-when-it-goes-wrong" };
const FN = "tt-weekly-export";

async function fn(ctx) {
  if (!("fn" in ctx.memo)) {
    const out = await orNull(ctx.aws, ["lambda", "get-function", "--function-name", FN], ["ResourceNotFoundException"]);
    ctx.memo.fn = out?.Configuration || null;
  }
  return ctx.memo.fn;
}
const bucket = (ctx) => `tt-exports-${ctx.config.accountId}`;

export default function checks() {
  return [
    {
      id: "s19.function.found",
      title: `${FN} is configured from the environment, with no secrets in it`,
      run: async (ctx) => {
        const f = await fn(ctx);
        if (!f) return fail(`No Lambda function ${FN}.`, PAGE.lab, "Create it as in the lab (Python, author from scratch).");
        const env = f.Environment?.Variables || {};
        const missing = ["API_URL", "EXPORT_BUCKET", "TOPIC_ARN"].filter((k) => !env[k]);
        if (missing.length) return fail(`Missing environment variables: ${missing.join(", ")}.`, PAGE.lab, "Configuration → Environment variables.");
        const secretish = Object.keys(env).filter((k) => /PASSWORD|SECRET|TOKEN|KEY$/i.test(k));
        if (secretish.length) return fail(`${secretish.join(", ")} looks like a secret in plain environment variables.`, PAGE.lambda, "Read it from Parameter Store at run time instead.");
        return pass(`${f.Runtime}, timeout ${f.Timeout}s`);
      },
    },
    {
      id: "s19.role.scoped",
      title: "The function's role allows only what the export needs",
      run: async (ctx) => {
        const f = await fn(ctx);
        if (!f) return skip(`needs ${FN}`);
        const role = f.Role.split("/").pop();
        const policies = await inlinePolicies(ctx.aws, role);
        const all = policies.flatMap((p) => p.statements);
        const problems = tooWide(all);
        const puts = all.filter((s) => s.Effect === "Allow" && s.Action.some((a) => /^s3:PutObject$/i.test(a)));
        if (!puts.length) problems.push("no s3:PutObject: the export cannot be written");
        for (const r of puts.flatMap((s) => s.Resource)) if (!/\/exports\/\*$/.test(r)) problems.push(`s3:PutObject on ${r} (only …/exports/* is needed)`);
        return problems.length ? fail(problems.join("; "), PAGE.lambda, "Edit the inline policy tt-weekly-export-access as in the lab.") : pass(role);
      },
    },
    {
      id: "s19.schedule.enabled",
      title: "The weekly schedule is enabled and targets the function",
      run: async (ctx) => {
        const f = await fn(ctx);
        const s = await orNull(ctx.aws, ["scheduler", "get-schedule", "--name", FN], ["ResourceNotFoundException"]);
        if (!s) return fail(`No EventBridge Scheduler schedule named ${FN}.`, PAGE.triggers, "Scheduler → Create schedule: recurring, cron-based, your time zone.");
        if (f && s.Target?.Arn !== f.FunctionArn) return fail("The schedule does not target tt-weekly-export.", PAGE.triggers);
        if (!/^cron\(/.test(s.ScheduleExpression || "")) return fail(`The schedule is ${s.ScheduleExpression}, not a cron expression.`, PAGE.triggers);
        if (s.State !== "ENABLED") return warn(`The schedule is ${s.State}. Fine while tt-alb is down (the lab says to disable it); enable it again afterwards.`, PAGE.triggers);
        return pass(`${s.ScheduleExpression} ${s.ScheduleExpressionTimezone || "UTC"}`);
      },
    },
    {
      id: "s19.bucket.export",
      title: "An export is in the private bucket",
      run: async (ctx) => {
        const name = bucket(ctx);
        const block = await ctx.aws(["s3api", "get-public-access-block", "--bucket", name]).catch((e) => (e.code === "NoSuchBucket" ? null : {}));
        if (block === null) return fail(`No bucket ${name}.`, PAGE.lab);
        const c = block.PublicAccessBlockConfiguration || {};
        if (!(c.BlockPublicAcls && c.IgnorePublicAcls && c.BlockPublicPolicy && c.RestrictPublicBuckets)) return fail(`${name} does not block all public access: exports contain every customer's tasks.`, PAGE.lab, "Permissions → Block public access → all four on.");
        const out = await ctx.aws(["s3api", "list-objects-v2", "--bucket", name, "--prefix", "exports/", "--max-items", "5"]);
        const n = (out.Contents || []).length;
        return n ? pass(`${n} export file(s), newest ${out.Contents.map((o) => o.Key).sort().pop()}`) : fail("No file under exports/ yet.", PAGE.wrong, "Run the one-time schedule or the Test button, then read the function's logs.");
      },
    },
    {
      id: "s19.alarm.errors",
      title: "An alarm watches the function's errors",
      run: async (ctx) => {
        const out = await ctx.aws(["cloudwatch", "describe-alarms-for-metric", "--namespace", "AWS/Lambda", "--metric-name", "Errors", "--dimensions", `Name=FunctionName,Value=${FN}`]);
        const a = (out.MetricAlarms || []).find((x) => (x.AlarmActions || []).length);
        if (!(out.MetricAlarms || []).length) return fail(`No alarm on ${FN}'s Errors metric: a failing export would go unnoticed for weeks.`, PAGE.wrong, "Function → Monitor → Create alarm on Errors ≥ 1, notify the tt-exports topic.");
        return a ? pass(`${a.AlarmName}: ${a.StateValue}`) : fail("The Errors alarm notifies nobody.", PAGE.wrong, "Add an SNS notification to the alarm.");
      },
    },
  ];
}
