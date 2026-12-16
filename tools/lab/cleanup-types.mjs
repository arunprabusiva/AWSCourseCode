// Clean-up steps by type: each type has describe(step), shown before the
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
          // Say how many servers are left whenever the number changes, instead of 15 silent minutes.
          let last = (out.AutoScalingGroups[0].Instances || []).length;
          const gone = await waitUntil(async () => {
            const g = (await aws(["autoscaling", "describe-auto-scaling-groups", "--auto-scaling-group-names", name])).AutoScalingGroups?.[0];
            if (!g) return true;
            const left = (g.Instances || []).length;
            if (left !== last) log(`  ${name}: ${left} server${left === 1 ? "" : "s"} still shutting down`);
            last = left;
            return false;
          });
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

// ---- stages 21–27 -----------------------------------------------------------

async function accountId(aws) {
  const me = await aws(["sts", "get-caller-identity"]);
  return me.Account;
}
const fill = (name, account) => name.replace("{accountId}", account);

/** Empty a bucket, every version and delete marker included, then delete it. */
async function emptyAndDeleteBucket(aws, bucket, log) {
  for (let round = 0; round < 1000; round++) {
    const out = await aws(["s3api", "list-object-versions", "--bucket", bucket, "--max-items", "1000"]);
    const objects = [...(out.Versions || []), ...(out.DeleteMarkers || [])].map((v) => ({ Key: v.Key, VersionId: v.VersionId }));
    if (!objects.length) break;
    await aws(["s3api", "delete-objects", "--bucket", bucket, "--delete", JSON.stringify({ Objects: objects, Quiet: true })]);
    log(`  removed ${objects.length} object version(s) from ${bucket}`);
  }
  await aws(["s3api", "delete-bucket", "--bucket", bucket], { json: false });
  log(`  deleted bucket ${bucket}`);
}

Object.assign(CLEANUP_TYPES, {
  buckets: {
    describe: (s) => `S3 bucket ${s.names.join(", ")} with every object and version in it`,
    async run(aws, step, log) {
      const problems = [];
      const account = await accountId(aws);
      for (const raw of step.names) {
        const bucket = fill(raw, account);
        const head = await orNull(aws, ["s3api", "head-bucket", "--bucket", bucket], ["404", "NoSuchBucket", "NotFound"]);
        if (!head) continue;
        await attempt(problems, bucket, () => emptyAndDeleteBucket(aws, bucket, log));
      }
      return problems;
    },
  },

  codeDeploy: {
    describe: (s) => `CodeDeploy application ${s.applications.join(", ")} and its deployment groups`,
    async run(aws, step, log) {
      const problems = [];
      for (const app of step.applications) {
        const found = await orNull(aws, ["deploy", "get-application", "--application-name", app], ["ApplicationDoesNotExistException"]);
        if (!found) continue;
        await attempt(problems, app, async () => {
          await aws(["deploy", "delete-application", "--application-name", app], { json: false });
          log(`  deleted CodeDeploy application ${app}`);
        });
      }
      return problems;
    },
  },

  roles: {
    describe: (s) => `IAM role ${s.names.join(", ")} with its inline policies (identity providers are kept: other repositories may use them)`,
    async run(aws, step, log) {
      const problems = [];
      for (const role of step.names) {
        const found = await orNull(aws, ["iam", "get-role", "--role-name", role], ["NoSuchEntity"]);
        if (!found) continue;
        await attempt(problems, role, async () => {
          const profiles = (await aws(["iam", "list-instance-profiles-for-role", "--role-name", role])).InstanceProfiles || [];
          for (const p of profiles) {
            const out = await aws(["ec2", "describe-instances", "--filters", `Name=iam-instance-profile.arn,Values=${p.Arn}`, "Name=instance-state-name,Values=pending,running,stopping,stopped"]);
            const users = (out.Reservations || []).flatMap((r) => r.Instances || []).map((i) => i.InstanceId);
            if (users.length) throw new Error(`still used by ${users.join(", ")}; clean up those servers first`);
          }
          for (const p of profiles) {
            await aws(["iam", "remove-role-from-instance-profile", "--instance-profile-name", p.InstanceProfileName, "--role-name", role], { json: false });
            // The console makes a profile with the role's own name; one with another name is not ours to delete.
            if (p.InstanceProfileName === role) await aws(["iam", "delete-instance-profile", "--instance-profile-name", role], { json: false });
          }
          const inline = await aws(["iam", "list-role-policies", "--role-name", role]);
          for (const p of inline.PolicyNames || []) await aws(["iam", "delete-role-policy", "--role-name", role, "--policy-name", p], { json: false });
          const attached = await aws(["iam", "list-attached-role-policies", "--role-name", role]);
          for (const p of attached.AttachedPolicies || []) await aws(["iam", "detach-role-policy", "--role-name", role, "--policy-arn", p.PolicyArn], { json: false });
          await aws(["iam", "delete-role", "--role-name", role], { json: false });
          log(`  deleted role ${role}`);
        });
      }
      return problems;
    },
  },

  ecs: {
    describe: (s) => `ECS service ${s.services.join(", ")} (scaled to 0, then deleted), cluster ${s.cluster}, and log group ${(s.logGroups || []).join(", ")}`,
    async run(aws, step, log) {
      const problems = [];
      const out = await aws(["ecs", "describe-services", "--cluster", step.cluster, "--services", ...step.services]).catch((e) => {
        if (e.code === "ClusterNotFoundException") return { services: [] };
        throw e;
      });
      const live = (out.services || []).filter((s) => s.status !== "INACTIVE").map((s) => s.serviceName);
      for (const svc of live) {
        await attempt(problems, svc, async () => {
          await aws(["ecs", "update-service", "--cluster", step.cluster, "--service", svc, "--desired-count", "0"]);
          await aws(["ecs", "delete-service", "--cluster", step.cluster, "--service", svc, "--force"]);
          log(`  deleting service ${svc}; waiting for its tasks to stop`);
          await aws(["ecs", "wait", "services-inactive", "--cluster", step.cluster, "--services", svc], { json: false, timeoutMs: 900000 });
          log(`  deleted service ${svc}`);
        });
      }
      const clusters = await aws(["ecs", "describe-clusters", "--clusters", step.cluster]);
      if ((clusters.clusters || []).some((c) => c.status === "ACTIVE")) {
        await attempt(problems, step.cluster, async () => {
          await aws(["ecs", "delete-cluster", "--cluster", step.cluster]);
          log(`  deleted cluster ${step.cluster}`);
        });
      }
      for (const group of step.logGroups || []) {
        const lg = await aws(["logs", "describe-log-groups", "--log-group-name-prefix", group]);
        if (!(lg.logGroups || []).some((g) => g.logGroupName === group)) continue;
        await attempt(problems, group, async () => {
          await aws(["logs", "delete-log-group", "--log-group-name", group], { json: false });
          log(`  deleted log group ${group}`);
        });
      }
      return problems;
    },
  },

  targetGroups: {
    describe: (s) => `target group ${s.names.join(", ")}; listener rules that use it are removed, and a listener that forwards to it goes back to ${s.fallback || "nothing (it is deleted)"}`,
    async run(aws, step, log) {
      const problems = [];
      for (const name of step.names) {
        const out = await orNull(aws, ["elbv2", "describe-target-groups", "--names", name], ["TargetGroupNotFound"]);
        const tg = out?.TargetGroups?.[0];
        if (!tg) continue;
        await attempt(problems, name, async () => {
          const fb = step.fallback ? await orNull(aws, ["elbv2", "describe-target-groups", "--names", step.fallback], ["TargetGroupNotFound"]) : null;
          const fallback = fb?.TargetGroups?.[0];
          for (const lbArn of tg.LoadBalancerArns || []) {
            const listeners = await aws(["elbv2", "describe-listeners", "--load-balancer-arn", lbArn]);
            for (const l of listeners.Listeners || []) {
              const rules = await aws(["elbv2", "describe-rules", "--listener-arn", l.ListenerArn]);
              for (const r of rules.Rules || []) {
                if (!JSON.stringify(r.Actions || []).includes(tg.TargetGroupArn)) continue;
                if (!r.IsDefault) {
                  await aws(["elbv2", "delete-rule", "--rule-arn", r.RuleArn], { json: false });
                  log(`  removed a listener rule that sent traffic to ${name}`);
                } else if (fallback) {
                  await aws(["elbv2", "modify-listener", "--listener-arn", l.ListenerArn, "--default-actions", JSON.stringify([{ Type: "forward", TargetGroupArn: fallback.TargetGroupArn }])]);
                  log(`  pointed the port ${l.Port} listener back at ${step.fallback}`);
                } else {
                  await aws(["elbv2", "delete-listener", "--listener-arn", l.ListenerArn], { json: false });
                  log(`  deleted the port ${l.Port} listener, which sent traffic to ${name}`);
                }
              }
            }
          }
          await aws(["elbv2", "delete-target-group", "--target-group-arn", tg.TargetGroupArn], { json: false });
          log(`  deleted target group ${name}`);
        });
      }
      return problems;
    },
  },

  ecr: {
    describe: (s) => `ECR repository ${s.names.join(", ")} with all its images`,
    async run(aws, step, log) {
      const problems = [];
      for (const name of step.names) {
        const found = await orNull(aws, ["ecr", "describe-repositories", "--repository-names", name], ["RepositoryNotFoundException"]);
        if (!found) continue;
        await attempt(problems, name, async () => {
          await aws(["ecr", "delete-repository", "--repository-name", name, "--force"]);
          log(`  deleted ECR repository ${name}`);
        });
      }
      return problems;
    },
  },

  cloudFront: {
    describe: (s) => `the CloudFront distribution with an origin containing "${s.originContains}" (disabled first, then deleted: this takes 10–20 minutes)`,
    async run(aws, step, log) {
      const problems = [];
      const list = await aws(["cloudfront", "list-distributions"]);
      const dists = (list.DistributionList?.Items || []).filter((d) => (d.Origins?.Items || []).some((o) => o.DomainName.includes(step.originContains)));
      for (const d of dists) {
        await attempt(problems, d.Id, async () => {
          let cfg = await aws(["cloudfront", "get-distribution-config", "--id", d.Id]);
          if (cfg.DistributionConfig.Enabled) {
            await aws(["cloudfront", "update-distribution", "--id", d.Id, "--if-match", cfg.ETag, "--distribution-config", JSON.stringify({ ...cfg.DistributionConfig, Enabled: false })]);
            log(`  disabled distribution ${d.Id}; waiting until CloudFront has rolled that out (10–20 minutes)`);
          }
          await aws(["cloudfront", "wait", "distribution-deployed", "--id", d.Id], { json: false, timeoutMs: 2700000 });
          cfg = await aws(["cloudfront", "get-distribution-config", "--id", d.Id]);
          await aws(["cloudfront", "delete-distribution", "--id", d.Id, "--if-match", cfg.ETag], { json: false });
          log(`  deleted distribution ${d.Id}`);
        });
      }
      return problems;
    },
  },

  waf: {
    describe: (s) => `WAF web ACL ${s.names.join(", ")} (global, kept in us-east-1)`,
    async run(aws, step, log) {
      const problems = [];
      const list = await aws(["wafv2", "list-web-acls", "--scope", "CLOUDFRONT", "--region", "us-east-1"]);
      for (const acl of (list.WebACLs || []).filter((a) => step.names.includes(a.Name))) {
        await attempt(problems, acl.Name, async () => {
          await aws(["wafv2", "delete-web-acl", "--scope", "CLOUDFRONT", "--region", "us-east-1", "--name", acl.Name, "--id", acl.Id, "--lock-token", acl.LockToken], { json: false });
          log(`  deleted web ACL ${acl.Name}`);
        });
      }
      return problems;
    },
  },

  note: {
    describe: (s) => s.text,
    async run(_aws, step, log) {
      log(`  note: ${step.text}`);
      return [];
    },
  },
});

/**
 * Delete a security group, retrying for about 90 seconds while AWS still reports it in use: network
 * interfaces of a just-deleted ECS service, load balancer or instance take a moment to go.
 */
export async function deleteSecurityGroup(aws, groupId, log, { tries = 7 } = {}) {
  for (let i = 1; ; i++) {
    try {
      await aws(["ec2", "delete-security-group", "--group-id", groupId], { json: false });
      return;
    } catch (e) {
      if (e.code !== "DependencyViolation" || i >= tries) throw e;
      if (i === 1) log(`  ${groupId} is still in use by a network interface that is going away; retrying`);
      await sleep(pollMs());
    }
  }
}

CLEANUP_TYPES.eks = {
  describe: (s) => `EKS cluster ${s.cluster}: the lab tool does not delete it. Delete the Ingress and workloads first, then run: eksctl delete cluster --name ${s.cluster} --wait`,
  async run(aws, step, log) {
    const c = await orNull(aws, ["eks", "describe-cluster", "--name", step.cluster], ["ResourceNotFoundException"]);
    if (!c) return [];
    log(`  EKS cluster ${step.cluster} still exists: delete the Ingress and workloads (kubectl delete -f k8s/ ...), then: eksctl delete cluster --name ${step.cluster} --wait`);
    return [`${step.cluster} is still running; delete it with eksctl as the stage 25 lab shows`];
  },
};

// ---- stages 3, 15 and 20 ----------------------------------------------------

Object.assign(CLEANUP_TYPES, {
  users: {
    describe: (s) => `IAM user ${s.names.join(", ")} with its password, keys and MFA devices`,
    async run(aws, step, log) {
      const problems = [];
      const change = (...args) => aws(["iam", ...args], { json: false });
      for (const name of step.names) {
        const who = ["--user-name", name];
        if (!(await orNull(aws, ["iam", "get-user", ...who], ["NoSuchEntity"]))) continue;
        await attempt(problems, name, async () => {
          // IAM refuses to delete a user that still has any of these.
          await change("delete-login-profile", ...who).catch((e) => {
            if (e.code !== "NoSuchEntity") throw e; // no console password
          });
          for (const k of (await aws(["iam", "list-access-keys", ...who])).AccessKeyMetadata || []) await change("delete-access-key", ...who, "--access-key-id", k.AccessKeyId);
          for (const m of (await aws(["iam", "list-mfa-devices", ...who])).MFADevices || []) {
            await change("deactivate-mfa-device", ...who, "--serial-number", m.SerialNumber);
            if (m.SerialNumber.includes(":mfa/")) await change("delete-virtual-mfa-device", "--serial-number", m.SerialNumber);
          }
          for (const g of (await aws(["iam", "list-groups-for-user", ...who])).Groups || []) await change("remove-user-from-group", ...who, "--group-name", g.GroupName);
          for (const p of (await aws(["iam", "list-attached-user-policies", ...who])).AttachedPolicies || []) await change("detach-user-policy", ...who, "--policy-arn", p.PolicyArn);
          for (const p of (await aws(["iam", "list-user-policies", ...who])).PolicyNames || []) await change("delete-user-policy", ...who, "--policy-name", p);
          await change("delete-user", ...who);
          log(`  deleted user ${name}`);
        });
      }
      return problems;
    },
  },

  groups: {
    describe: (s) => `IAM group ${s.names.join(", ")} (kept if it still has members)`,
    async run(aws, step, log) {
      const problems = [];
      const change = (...args) => aws(["iam", ...args], { json: false });
      for (const name of step.names) {
        const which = ["--group-name", name];
        const found = await orNull(aws, ["iam", "get-group", ...which], ["NoSuchEntity"]);
        if (!found) continue;
        if (found.Users?.length) {
          problems.push(`${name} still has members (${found.Users.map((u) => u.UserName).join(", ")}): remove them from the group first if it should go`);
          continue;
        }
        await attempt(problems, name, async () => {
          for (const p of (await aws(["iam", "list-attached-group-policies", ...which])).AttachedPolicies || []) await change("detach-group-policy", ...which, "--policy-arn", p.PolicyArn);
          for (const p of (await aws(["iam", "list-group-policies", ...which])).PolicyNames || []) await change("delete-group-policy", ...which, "--policy-name", p);
          await change("delete-group", ...which);
          log(`  deleted group ${name}`);
        });
      }
      return problems;
    },
  },

  efs: {
    describe: (s) => `EFS file system ${s.names.join(", ")} with every file in it, its mount targets, and the efs-sg and instance-sg security groups the launch wizard made for it`,
    async run(aws, step, log) {
      const problems = [];
      const all = (await aws(["efs", "describe-file-systems"])).FileSystems || [];
      for (const fs of all.filter((f) => step.names.includes(f.Name))) {
        await attempt(problems, fs.Name, async () => {
          const id = ["--file-system-id", fs.FileSystemId];
          const mountTargets = async () => (await aws(["efs", "describe-mount-targets", ...id])).MountTargets || [];
          const targets = await mountTargets();
          // Read the security groups now: without the mount targets nothing links them to this lab.
          const groupIds = new Set();
          for (const t of targets) {
            const out = await aws(["efs", "describe-mount-target-security-groups", "--mount-target-id", t.MountTargetId]);
            for (const g of out.SecurityGroups || []) groupIds.add(g);
          }
          const groups = groupIds.size ? (await aws(["ec2", "describe-security-groups", "--group-ids", ...groupIds])).SecurityGroups || [] : [];
          for (const t of targets) await aws(["efs", "delete-mount-target", "--mount-target-id", t.MountTargetId], { json: false });
          if (!(await waitUntil(async () => !(await mountTargets()).length))) throw new Error("its mount targets are still being deleted; run cleanup again later");
          await aws(["efs", "delete-file-system", ...id], { json: false });
          log(`  deleted file system ${fs.Name} (${fs.FileSystemId})`);
          await deleteWizardGroups(aws, groups, problems, log);
        });
      }
      return problems;
    },
  },

  labBuckets: {
    describe: (s) => `the S3 bucket with "${s.contains}" in its name, every version included (only if it holds nothing but ${s.onlyKeys.join(", ")})`,
    async run(aws, step, log) {
      const problems = [];
      const names = ((await aws(["s3api", "list-buckets"])).Buckets || []).map((b) => b.Name).filter((n) => n.includes(step.contains));
      for (const bucket of names) {
        await attempt(problems, bucket, async () => {
          // The learner chose the name, so make sure this really is the lab's bucket before emptying it.
          const out = await aws(["s3api", "list-object-versions", "--bucket", bucket, "--max-items", "1000"]);
          const keys = new Set([...(out.Versions || []), ...(out.DeleteMarkers || [])].map((v) => v.Key));
          const other = [...keys].filter((k) => !step.onlyKeys.includes(k));
          if (other.length || out.NextToken) {
            const shown = other.length ? ` (${other.slice(0, 3).join(", ")}${other.length > 3 ? ", ..." : ""})` : "";
            throw new Error(`not deleted, because it holds more than the lab's files${shown}. Empty and delete it yourself in S3 if you are sure`);
          }
          await emptyAndDeleteBucket(aws, bucket, log);
        });
      }
      return problems;
    },
  },

  stacks: {
    describe: (s) => `CloudFormation stack ${s.names.join(", ")} with everything in it`,
    async run(aws, step, log) {
      const problems = [];
      const live = await aws(["cloudformation", "list-stacks", "--stack-status-filter", "CREATE_COMPLETE", "UPDATE_COMPLETE", "UPDATE_ROLLBACK_COMPLETE", "ROLLBACK_COMPLETE", "ROLLBACK_FAILED", "CREATE_FAILED", "DELETE_FAILED"]);
      for (const { StackName: name } of (live.StackSummaries || []).filter((s) => step.names.includes(s.StackName))) {
        await attempt(problems, name, async () => {
          await aws(["cloudformation", "delete-stack", "--stack-name", name], { json: false });
          await aws(["cloudformation", "wait", "stack-delete-complete", "--stack-name", name], { json: false, timeoutMs: 1800000 });
          log(`  deleted stack ${name}`);
        });
      }
      return problems;
    },
  },
});

/**
 * The EC2 launch wizard makes a pair: efs-sg-N on the mount targets allows NFS from instance-sg-N on the
 * servers, and instance-sg-N names efs-sg-N in its outbound rule. Break the first link, then delete the
 * servers' group, then the file system's. Groups with other names are the learner's own and stay.
 */
async function deleteWizardGroups(aws, groups, problems, log) {
  for (const efsGroup of groups.filter((g) => g.GroupName.startsWith("efs-sg"))) {
    await attempt(problems, `${efsGroup.GroupName} (${efsGroup.GroupId})`, async () => {
      const sources = [...new Set((efsGroup.IpPermissions || []).flatMap((p) => (p.UserIdGroupPairs || []).map((u) => u.GroupId)))].filter((id) => id !== efsGroup.GroupId);
      const clients = sources.length ? (await aws(["ec2", "describe-security-groups", "--group-ids", ...sources])).SecurityGroups || [] : [];
      for (const g of clients.filter((c) => c.GroupName.startsWith("instance-sg"))) {
        await revokeReferences(aws, efsGroup.VpcId, g.GroupId, log);
        await deleteSecurityGroup(aws, g.GroupId, log);
        log(`  deleted security group ${g.GroupName} (${g.GroupId})`);
      }
      await deleteSecurityGroup(aws, efsGroup.GroupId, log);
      log(`  deleted security group ${efsGroup.GroupName} (${efsGroup.GroupId})`);
    });
  }
}
