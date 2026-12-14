// Stage 27 checks: least-privilege deploy role, threat detection that reaches a person, and the access analyzer.
// Read-only: iam, guardduty, accessanalyzer, events and sns calls.
import { pass, fail, skip, warn, inlinePolicies, tooWide, orNull } from "../../tools/lab/checks/common.mjs";

const PAGE = { why: "s27-why-defence", lp: "s15-least-privilege", detect: "s27-detection", console: "s27-console-tour", lab: "s27-lab" };

export default function checks() {
  return [
    ...["tt-github-deploy", "tt-ecs-execution-role"].map((role) => ({
      id: `s27.role.${role.replace(/^tt-/, "")}`,
      title: `${role} grants no wildcard actions and no PassRole on every role`,
      run: async (ctx) => {
        const exists = await orNull(ctx.aws, ["iam", "get-role", "--role-name", role], ["NoSuchEntity"]);
        if (!exists) return skip(`${role} does not exist`);
        const policies = await inlinePolicies(ctx.aws, role);
        const problems = policies.flatMap((p) => tooWide(p.statements).map((x) => `${p.name}: ${x}`));
        const attached = await ctx.aws(["iam", "list-attached-role-policies", "--role-name", role]);
        const admin = (attached.AttachedPolicies || []).filter((p) => /AdministratorAccess|PowerUserAccess|FullAccess$/.test(p.PolicyName)).map((p) => `${p.PolicyName} attached`);
        const all = [...problems, ...admin];
        return all.length ? fail(all.join("; "), PAGE.lp, "Use Last accessed and CloudTrail to list what the role really calls, and allow only those actions, on those resources.") : pass(`${policies.length} inline polic${policies.length === 1 ? "y" : "ies"}, no wildcards`);
      },
    })),
    {
      id: "s27.guardduty.on",
      title: "GuardDuty is on in this Region",
      run: async (ctx) => {
        const out = await ctx.aws(["guardduty", "list-detectors"]);
        const id = out.DetectorIds?.[0];
        if (!id) return warn("GuardDuty is not on here. Fine if you turned it off after the trial on purpose; otherwise turn it on.", PAGE.detect);
        const d = await ctx.aws(["guardduty", "get-detector", "--detector-id", id]);
        return d.Status === "ENABLED" ? pass(`detector ${id}`) : warn(`GuardDuty detector ${id} is ${d.Status}.`, PAGE.detect);
      },
    },
    {
      id: "s27.guardduty.routed",
      title: "High-severity findings reach tt-alerts",
      run: async (ctx) => {
        const rule = await orNull(ctx.aws, ["events", "describe-rule", "--name", "tt-guardduty-high"], ["ResourceNotFoundException"]);
        if (!rule) return fail("No EventBridge rule tt-guardduty-high: findings only wait in the console.", PAGE.detect, "Create it with the pattern from the threat detection page (source aws.guardduty, severity ≥ 7), target tt-alerts.");
        if (rule.State !== "ENABLED") return fail("tt-guardduty-high is disabled.", PAGE.detect);
        if (!/aws\.guardduty/.test(rule.EventPattern || "")) return fail("tt-guardduty-high does not match GuardDuty findings.", PAGE.detect);
        const t = await ctx.aws(["events", "list-targets-by-rule", "--rule", "tt-guardduty-high"]);
        return (t.Targets || []).some((x) => /:tt-alerts$/.test(x.Arn)) ? pass("→ tt-alerts") : fail("tt-guardduty-high does not target tt-alerts.", PAGE.detect);
      },
    },
    {
      id: "s27.analyzer.clean",
      title: "The external access analyzer has no unexplained findings",
      run: async (ctx) => {
        const out = await ctx.aws(["accessanalyzer", "list-analyzers", "--type", "ACCOUNT"]);
        const a = (out.analyzers || []).find((x) => x.status === "ACTIVE");
        if (!a) return fail("No active account analyzer for external access.", PAGE.lab, "IAM → Access analyzer → Create analyzer: external access, zone of trust the current account.");
        const f = await ctx.aws(["accessanalyzer", "list-findings", "--analyzer-arn", a.arn, "--filter", '{"status":{"eq":["ACTIVE"]}}']);
        const active = f.findings || [];
        return active.length
          ? fail(`${active.length} active finding(s): ${active.slice(0, 3).map((x) => x.resource || x.resourceType).join(", ")}.`, PAGE.lab, "For each: fix it if the access is not meant, or archive it with a note saying why it is expected.")
          : pass(`${a.name}: no active findings`);
      },
    },
  ];
}
