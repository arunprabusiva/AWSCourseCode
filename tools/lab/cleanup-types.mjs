// Clean-up steps for the billable stages (14–18): each type has describe(step), shown before the
// learner confirms, and run(aws, step, log), which deletes and returns a list of problems.
// Safe defaults: a database keeps a final snapshot unless the step says otherwise, deletion
// protection is reported and never switched off, and every delete waits until the thing is gone.
import { orNull } from "./checks/common.mjs";

const pollMs = () => Number(process.env.LAB_POLL_MS ?? 15000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);

async function attempt(problems, label, fn) {
  try {
    await fn();
  } catch (e) {
    problems.push(`${label}: ${e.message}`);
  }
}

async function waitUntil(check, { tries = 60 } = {}) {
  for (let i = 0; i < tries; i++) {
    if (await check()) return true;
    await sleep(pollMs());
  }
  return false;
}

export const CLEANUP_TYPES = {
  rds: {
    describe: (s) => s.names.map((n) => (s.finalSnapshot === false ? `database ${n} (no snapshot)` : `database ${n} (a final snapshot ${n}-final-<time> is kept; it costs a little storage each month until you delete it)`)).join("; "),
    async run(aws, step, log) {
      const problems = [];
      for (const name of step.names) {
        const out = await orNull(aws, ["rds", "describe-db-instances", "--db-instance-identifier", name], ["DBInstanceNotFound", "DBInstanceNotFoundFault"]);
        const db = out?.DBInstances?.[0];
        if (!db) continue;
        if (db.DeletionProtection) {
          problems.push(`${name}: deletion protection is on. Turn it off yourself (Modify → Deletion protection) if you really mean to delete it, then run cleanup again.`);
          continue;
        }
        const keep = step.finalSnapshot !== false;
        const args = ["rds", "delete-db-instance", "--db-instance-identifier", name,
          ...(keep ? ["--final-db-snapshot-identifier", `${name}-final-${stamp()}`] : ["--skip-final-snapshot", "--delete-automated-backups"])];
        await attempt(problems, name, async () => {
          if (db.DBInstanceStatus !== "deleting") await aws(args, { json: false });
          log(`  deleting database ${name}${keep ? " (keeping a final snapshot)" : ""}; this takes several minutes`);
          await aws(["rds", "wait", "db-instance-deleted", "--db-instance-identifier", name], { json: false, timeoutMs: 1800000 });
          log(`  deleted database ${name}`);
        });
      }
      return problems;
    },
  },

  loadBalancers: {
    describe: (s) => `load balancer ${s.names.join(", ")} and target groups ${(s.targetGroups || []).join(", ")}`,
    async run(aws, step, log) {
      const problems = [];
      for (const name of step.names) {
        const out = await orNull(aws, ["elbv2", "describe-load-balancers", "--names", name], ["LoadBalancerNotFound"]);
        const lb = out?.LoadBalancers?.[0];
        if (!lb) continue;
        await attempt(problems, name, async () => {
          await aws(["elbv2", "delete-load-balancer", "--load-balancer-arn", lb.LoadBalancerArn], { json: false });
          await aws(["elbv2", "wait", "load-balancers-deleted", "--load-balancer-arns", lb.LoadBalancerArn], { json: false, timeoutMs: 900000 });
          log(`  deleted load balancer ${name}`);
        });
      }
      for (const name of step.targetGroups || []) {
        const out = await orNull(aws, ["elbv2", "describe-target-groups", "--names", name], ["TargetGroupNotFound"]);
        const tg = out?.TargetGroups?.[0];
        if (!tg) continue;
        await attempt(problems, name, async () => {
          await aws(["elbv2", "delete-target-group", "--target-group-arn", tg.TargetGroupArn], { json: false });
          log(`  deleted target group ${name}`);
        });
      }
      return problems;
    },
  },

  autoScaling: {
    describe: (s) => `Auto Scaling group ${s.groups.join(", ")} with its servers, and launch template ${(s.launchTemplates || []).join(", ")}`,
    async run(aws, step, log) {
      const problems = [];
      for (const name of step.groups) {
        const out = await aws(["autoscaling", "describe-auto-scaling-groups", "--auto-scaling-group-names", name]);
        if (!out.AutoScalingGroups?.length) continue;
        await attempt(problems, name, async () => {
          await aws(["autoscaling", "delete-auto-scaling-group", "--auto-scaling-group-name", name, "--force-delete"], { json: false });
          log(`  deleting Auto Scaling group ${name} and terminating its servers`);
          const gone = await waitUntil(async () => !(await aws(["autoscaling", "describe-auto-scaling-groups", "--auto-scaling-group-names", name])).AutoScalingGroups?.length);
          if (!gone) throw new Error("still deleting after 15 minutes; run cleanup again later");
          log(`  deleted Auto Scaling group ${name}`);
        });
      }
      for (const name of step.launchTemplates || []) {
        const out = await orNull(aws, ["ec2", "describe-launch-templates", "--launch-template-names", name], ["InvalidLaunchTemplateName.NotFoundException"]);
        if (!out?.LaunchTemplates?.length) continue;
        await attempt(problems, name, async () => {
          await aws(["ec2", "delete-launch-template", "--launch-template-name", name], { json: false });
          log(`  deleted launch template ${name}`);
        });
      }
      return problems;
    },
  },

  images: {
    describe: (s) => `images ${s.names.join(", ")} and their snapshots`,
    async run(aws, step, log) {
      const problems = [];
      const out = await aws(["ec2", "describe-images", "--owners", "self", "--filters", `Name=name,Values=${step.names.join(",")}`]);
      for (const img of out.Images || []) {
        await attempt(problems, img.Name, async () => {
          await aws(["ec2", "deregister-image", "--image-id", img.ImageId], { json: false });
          for (const m of img.BlockDeviceMappings || []) {
            if (m.Ebs?.SnapshotId) await aws(["ec2", "delete-snapshot", "--snapshot-id", m.Ebs.SnapshotId], { json: false });
          }
          log(`  deleted image ${img.Name} (${img.ImageId}) and its snapshots`);
        });
      }
      return problems;
    },
  },

  monitoring: {
    describe: (s) => [
      s.alarms?.length && `alarms ${s.alarms.join(", ")}`,
      s.dashboards?.length && `dashboard ${s.dashboards.join(", ")}`,
      s.rules?.length && `EventBridge rules ${s.rules.join(", ")}`,
      s.trails?.length && `trail ${s.trails.join(", ")} (its S3 bucket and logs stay: delete them in S3 if you no longer need them)`,
      s.topics?.length && `SNS topic ${s.topics.join(", ")} and its subscriptions`,
    ].filter(Boolean).join("; "),
    async run(aws, step, log) {
      const problems = [];
      if (step.alarms?.length) {
        const out = await aws(["cloudwatch", "describe-alarms", "--alarm-names", ...step.alarms]);
        const names = (out.MetricAlarms || []).map((a) => a.AlarmName);
        if (names.length) await attempt(problems, "alarms", async () => {
          await aws(["cloudwatch", "delete-alarms", "--alarm-names", ...names], { json: false });
          log(`  deleted alarms ${names.join(", ")}`);
        });
      }
      for (const name of step.dashboards || []) {
        const out = await aws(["cloudwatch", "list-dashboards", "--dashboard-name-prefix", name]);
        if (!(out.DashboardEntries || []).some((d) => d.DashboardName === name)) continue;
        await attempt(problems, name, async () => {
          await aws(["cloudwatch", "delete-dashboards", "--dashboard-names", name], { json: false });
          log(`  deleted dashboard ${name}`);
        });
      }
      for (const name of step.rules || []) {
        const rule = await orNull(aws, ["events", "describe-rule", "--name", name], ["ResourceNotFoundException"]);
        if (!rule) continue;
        await attempt(problems, name, async () => {
          const t = await aws(["events", "list-targets-by-rule", "--rule", name]);
          const ids = (t.Targets || []).map((x) => x.Id);
          if (ids.length) await aws(["events", "remove-targets", "--rule", name, "--ids", ...ids], { json: false });
          await aws(["events", "delete-rule", "--name", name], { json: false });
          log(`  deleted EventBridge rule ${name}`);
        });
      }
      for (const name of step.trails || []) {
        const out = await aws(["cloudtrail", "describe-trails", "--trail-name-list", name]);
        if (!(out.trailList || []).length) continue;
        await attempt(problems, name, async () => {
          await aws(["cloudtrail", "delete-trail", "--name", name], { json: false });
          log(`  deleted trail ${name} (its S3 bucket stays)`);
        });
      }
      if (step.topics?.length) {
        const out = await aws(["sns", "list-topics"]);
        for (const name of step.topics) {
          const arn = (out.Topics || []).map((t) => t.TopicArn).find((a) => a.endsWith(`:${name}`));
          if (!arn) continue;
          await attempt(problems, name, async () => {
            await aws(["sns", "delete-topic", "--topic-arn", arn], { json: false });
            log(`  deleted SNS topic ${name}`);
          });
        }
      }
      return problems;
    },
  },
};

/**
 * Remove inbound rules in the VPC that name `groupId` as their source, so the group can be deleted
 * (tt-web-sg's "HTTP from tt-alb-sg" otherwise blocks deleting tt-alb-sg).
 */
export async function revokeReferences(aws, vpcId, groupId, log) {
  const all = await aws(["ec2", "describe-security-groups", "--filters", `Name=vpc-id,Values=${vpcId}`]);
  for (const g of all.SecurityGroups || []) {
    if (g.GroupId === groupId) continue;
    const perms = (g.IpPermissions || [])
      .filter((p) => (p.UserIdGroupPairs || []).some((u) => u.GroupId === groupId))
      .map((p) => ({ IpProtocol: p.IpProtocol, FromPort: p.FromPort, ToPort: p.ToPort, UserIdGroupPairs: [{ GroupId: groupId }] }));
    if (!perms.length) continue;
    await aws(["ec2", "revoke-security-group-ingress", "--group-id", g.GroupId, "--ip-permissions", JSON.stringify(perms)], { json: false });
    log(`  removed ${perms.length} rule(s) in ${g.GroupName} that allowed traffic from the group being deleted`);
  }
}
