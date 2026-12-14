// Stage 23 checks: the API runs as the Fargate service tt-api behind tt-alb, and the servers are gone.
// Read-only: ecs, elbv2, ec2 and autoscaling describe calls.
import { pass, fail, skip, findVpc, findSecurityGroup, flattenRules, groupNames } from "../../tools/lab/checks/common.mjs";
import { targetGroup, healthyTargets } from "../16-load-balancer/verify.mjs";

const PAGE = { ecs: "module-28-ecs", taskdef: "s23-task-definitions", services: "s23-services", console: "s23-console-tour", lab: "s23-lab", wrong: "s23-when-it-goes-wrong" };
const SECRETISH = /PASSWORD|SECRET|TOKEN|DATABASE_URL|API_KEY/i;

async function service(ctx) {
  if (!("svc" in ctx.memo)) {
    const out = await ctx.aws(["ecs", "describe-services", "--cluster", "tt-cluster", "--services", "tt-api"]).catch((e) => {
      if (e.code === "ClusterNotFoundException") return { services: [] };
      throw e;
    });
    ctx.memo.svc = (out.services || []).find((s) => s.status === "ACTIVE") || null;
  }
  return ctx.memo.svc;
}

export default function checks() {
  return [
    {
      id: "s23.service.running",
      title: "tt-api runs on Fargate with its desired tasks",
      run: async (ctx) => {
        const s = await service(ctx);
        if (!s) return fail("No active service tt-api in the cluster tt-cluster.", PAGE.lab, "Create the cluster and the service as in the lab.");
        const fargate = s.launchType === "FARGATE" || (s.capacityProviderStrategy || []).some((c) => /FARGATE/.test(c.capacityProvider));
        if (!fargate) return fail("tt-api does not run on Fargate.", PAGE.services);
        if (s.desiredCount < 2) return fail(`tt-api wants ${s.desiredCount} task(s).`, PAGE.services, "Desired tasks 2, so one task can fail or be replaced while the other serves.");
        return s.runningCount >= s.desiredCount ? pass(`${s.runningCount}/${s.desiredCount} running`) : fail(`${s.runningCount} of ${s.desiredCount} tasks running.`, PAGE.wrong, "Service → Events and the stopped tasks' Stopped reason: image pull, health check or a crash.");
      },
    },
    {
      id: "s23.service.circuit-breaker",
      title: "A broken release rolls back by itself",
      run: async (ctx) => {
        const s = await service(ctx);
        if (!s) return skip("needs tt-api");
        const cb = s.deploymentConfiguration?.deploymentCircuitBreaker || {};
        return cb.enable && cb.rollback ? pass("circuit breaker with rollback") : fail("The deployment circuit breaker (with rollback) is off.", PAGE.services, "Update the service → Deployment options → Deployment failure detection: use the circuit breaker, with rollback.");
      },
    },
    {
      id: "s23.service.network",
      title: "Tasks use only tt-api-task-sg, which takes port 3000 only from tt-alb-sg",
      run: async (ctx) => {
        const s = await service(ctx);
        if (!s) return skip("needs tt-api");
        const ids = s.networkConfiguration?.awsvpcConfiguration?.securityGroups || [];
        const names = await groupNames(ctx.aws, ids);
        const list = ids.map((id) => names[id] || id);
        if (list.length !== 1 || list[0] !== "tt-api-task-sg") return fail(`tt-api's tasks use ${list.join(", ") || "no security group"}.`, PAGE.lab, "Update the service networking: security group tt-api-task-sg only.");
        const vpc = await findVpc(ctx.aws);
        const sg = vpc ? await findSecurityGroup(ctx.aws, vpc.VpcId, "tt-api-task-sg") : null;
        const alb = vpc ? await findSecurityGroup(ctx.aws, vpc.VpcId, "tt-alb-sg") : null;
        if (!sg || !alb) return skip("needs tt-api-task-sg and tt-alb-sg in tt-vpc");
        const other = flattenRules(sg.IpPermissions || []).filter((r) => r.source !== alb.GroupId);
        return other.length ? fail(`tt-api-task-sg also allows ${other.map((r) => `${r.from}-${r.to} from ${r.source}`).join(", ")}.`, PAGE.lab, "Keep only TCP 3000 from tt-alb-sg: the tasks have public IPs, so any other rule is open to the internet.") : pass("3000 from tt-alb-sg only");
      },
    },
    {
      id: "s23.taskdef.secrets",
      title: "The task definition takes secrets from Parameter Store or Secrets Manager",
      run: async (ctx) => {
        const s = await service(ctx);
        if (!s) return skip("needs tt-api");
        const out = await ctx.aws(["ecs", "describe-task-definition", "--task-definition", s.taskDefinition]);
        const containers = out.taskDefinition?.containerDefinitions || [];
        const plain = containers.flatMap((c) => (c.environment || []).filter((e) => SECRETISH.test(e.name)).map((e) => e.name));
        if (plain.length) return fail(`${plain.join(", ")} is a plain environment variable: anyone who can read the task definition sees it.`, PAGE.taskdef, "Move it to secrets (valueFrom the parameter or secret ARN), register a new revision and update the service.");
        const n = containers.reduce((a, c) => a + (c.secrets || []).length, 0);
        return pass(`${n} secret(s) by reference, revision ${String(s.taskDefinition).split(":").pop()}`);
      },
    },
    {
      id: "s23.tg.healthy",
      title: "tt-api-tg has two healthy IP targets",
      run: async (ctx) => {
        const tg = await targetGroup(ctx, "tt-api-tg");
        if (!tg) return fail("No target group tt-api-tg.", PAGE.lab, "Create it with target type IP, HTTP 3000, health check /api/health.");
        if (tg.TargetType !== "ip") return fail(`tt-api-tg has target type ${tg.TargetType}.`, PAGE.services, "Fargate tasks need target type IP. Create a new target group; the type cannot change.");
        const healthy = (await healthyTargets(ctx, tg)).filter((t) => t.TargetHealth?.State === "healthy");
        return healthy.length >= 2 ? pass(`${healthy.length} healthy`) : fail(`${healthy.length} healthy target(s) in tt-api-tg.`, PAGE.wrong, "Check tt-api-task-sg allows 3000 from tt-alb-sg, and the tasks' logs.");
      },
    },
    {
      id: "s23.servers.retired",
      title: "tt-web-asg runs no servers",
      run: async (ctx) => {
        const out = await ctx.aws(["autoscaling", "describe-auto-scaling-groups", "--auto-scaling-group-names", "tt-web-asg"]);
        const g = out.AutoScalingGroups?.[0];
        if (!g) return pass("tt-web-asg deleted");
        const n = (g.Instances || []).length;
        return n === 0 && g.DesiredCapacity === 0 ? pass("0 servers") : fail(`tt-web-asg still runs ${n} server(s) (desired ${g.DesiredCapacity}).`, PAGE.lab, "Once 100% of traffic goes to tt-api-tg, set the group's minimum and desired to 0 (or delete it). They are billed every hour.");
      },
    },
  ];
}
