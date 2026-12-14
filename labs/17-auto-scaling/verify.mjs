// Stage 17 checks: tt-web-asg replaces pets with a self-healing group.
// Read-only: autoscaling, ec2 and elbv2 describe calls.
import { pass, fail, skip, findInstance } from "../../tools/lab/checks/common.mjs";
import { targetGroup, healthyTargets } from "../16-load-balancer/verify.mjs";

const PAGE = { concept: "module-07-auto-scaling", policies: "s17-scaling-policies", console: "s17-console-tour", lab: "s17-lab", wrong: "s17-when-it-goes-wrong" };

async function asg(ctx) {
  if (!("asg" in ctx.memo)) {
    const out = await ctx.aws(["autoscaling", "describe-auto-scaling-groups", "--auto-scaling-group-names", "tt-web-asg"]);
    ctx.memo.asg = out.AutoScalingGroups?.[0] || null;
  }
  return ctx.memo.asg;
}

export default function checks() {
  return [
    {
      id: "s17.asg.found",
      title: "tt-web-asg uses the launch template tt-web-lt",
      run: async (ctx) => {
        const g = await asg(ctx);
        if (!g) return fail("No Auto Scaling group named tt-web-asg.", PAGE.console, "Create it as on the console page, from tt-web-lt.");
        const lt = g.LaunchTemplate?.LaunchTemplateName || g.MixedInstancesPolicy?.LaunchTemplate?.LaunchTemplateSpecification?.LaunchTemplateName;
        return lt === "tt-web-lt" ? pass(`tt-web-lt, version ${g.LaunchTemplate?.Version ?? "mixed"}`) : fail(`tt-web-asg launches from ${lt || "a launch configuration"}.`, PAGE.console, "Edit the group: launch template tt-web-lt, version Latest.");
      },
    },
    {
      id: "s17.asg.size",
      title: "Minimum 2, maximum 6",
      run: async (ctx) => {
        const g = await asg(ctx);
        if (!g) return skip("needs tt-web-asg");
        return g.MinSize >= 2 && g.MaxSize === 6
          ? pass(`min ${g.MinSize}, desired ${g.DesiredCapacity}, max ${g.MaxSize}`)
          : fail(`min ${g.MinSize}, max ${g.MaxSize}.`, PAGE.concept, "Minimum 2 keeps one server per zone after a failure; maximum 6 caps the bill on a runaway.");
      },
    },
    {
      id: "s17.asg.zones",
      title: "It spreads across two zones",
      run: async (ctx) => {
        const g = await asg(ctx);
        if (!g) return skip("needs tt-web-asg");
        const zones = g.AvailabilityZones || [];
        return zones.length >= 2 ? pass(zones.join(", ")) : fail(`tt-web-asg uses only ${zones.join("")}.`, PAGE.console, "Edit > Network: add tt-public-b.");
      },
    },
    {
      id: "s17.asg.elb-health",
      title: "It replaces servers that fail the ALB's health check",
      run: async (ctx) => {
        const g = await asg(ctx);
        if (!g) return skip("needs tt-web-asg");
        return g.HealthCheckType === "ELB"
          ? pass(`ELB health checks, grace ${g.HealthCheckGracePeriod}s`)
          : fail("The group only checks that the server is running (EC2 health checks).", PAGE.wrong, "Edit > Health checks > Turn on Elastic Load Balancing health checks. Otherwise a server with Nginx stopped stays in service forever.");
      },
    },
    {
      id: "s17.asg.target-group",
      title: "It registers its servers in tt-web-tg, and they are healthy",
      run: async (ctx) => {
        const g = await asg(ctx);
        const tg = await targetGroup(ctx, "tt-web-tg");
        if (!g || !tg) return skip("needs tt-web-asg and tt-web-tg");
        if (!(g.TargetGroupARNs || []).includes(tg.TargetGroupArn)) return fail("tt-web-asg is not attached to tt-web-tg: its servers get no traffic.", PAGE.console, "Edit > Load balancing > attach tt-web-tg.");
        const mine = new Set((g.Instances || []).map((i) => i.InstanceId));
        const healthy = (await healthyTargets(ctx, tg)).filter((t) => mine.has(t.Target?.Id) && t.TargetHealth?.State === "healthy");
        return healthy.length >= 2 ? pass(`${healthy.length} group servers healthy`) : fail(`${healthy.length} of the group's servers are healthy in tt-web-tg.`, PAGE.wrong, "Read the group's Activity, and the targets' health reasons.");
      },
    },
    {
      id: "s17.pets.gone",
      title: "tt-web-1 and tt-web-2 are retired",
      run: async (ctx) => {
        const left = [];
        for (const name of ["tt-web-1", "tt-web-2"]) if (await findInstance(ctx.aws, name)) left.push(name);
        return left.length
          ? fail(`${left.join(" and ")} still exist${left.length === 1 ? "s" : ""}.`, PAGE.lab, "Deregister them from tt-web-tg, wait for draining, then terminate them. They cost money and drift from the group's image.")
          : pass("only the group's servers remain");
      },
    },
  ];
}
