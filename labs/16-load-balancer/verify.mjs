// Stage 16 checks: tt-alb in front of two healthy servers, and no side door.
// Read-only: elbv2 and ec2 describe calls, and one HTTP request to the ALB.
import { pass, fail, skip, findVpc, findSecurityGroup, flattenRules, isWorld, orNull, groupNames } from "../../tools/lab/checks/common.mjs";

const PAGE = { concept: "module-08-elb", targets: "s16-listeners-targets", console: "s16-console-tour", lab: "s16-lab", wrong: "s16-when-it-goes-wrong" };

export async function alb(ctx) {
  if (!("alb" in ctx.memo)) {
    const out = await orNull(ctx.aws, ["elbv2", "describe-load-balancers", "--names", "tt-alb"], ["LoadBalancerNotFound"]);
    ctx.memo.alb = out?.LoadBalancers?.[0] || null;
  }
  return ctx.memo.alb;
}
export async function targetGroup(ctx, name) {
  ctx.memo.tg ??= {};
  if (!(name in ctx.memo.tg)) {
    const out = await orNull(ctx.aws, ["elbv2", "describe-target-groups", "--names", name], ["TargetGroupNotFound"]);
    ctx.memo.tg[name] = out?.TargetGroups?.[0] || null;
  }
  return ctx.memo.tg[name];
}
export async function healthyTargets(ctx, tg) {
  const out = await ctx.aws(["elbv2", "describe-target-health", "--target-group-arn", tg.TargetGroupArn]);
  return out.TargetHealthDescriptions || [];
}
async function group(ctx, name) {
  ctx.memo.sg ??= {};
  if (!(name in ctx.memo.sg)) {
    const vpc = await findVpc(ctx.aws);
    ctx.memo.sg[name] = vpc ? await findSecurityGroup(ctx.aws, vpc.VpcId, name) : null;
  }
  return ctx.memo.sg[name];
}

export default function checks() {
  return [
    {
      id: "s16.alb.found",
      title: "tt-alb is an internet-facing load balancer in two zones",
      run: async (ctx) => {
        const a = await alb(ctx);
        if (!a) return fail("No load balancer named tt-alb.", PAGE.console, "Create it as on the console page: Application Load Balancer, internet-facing, tt-public-a and tt-public-b.");
        const zones = (a.AvailabilityZones || []).map((z) => z.ZoneName);
        if (a.Scheme !== "internet-facing") return fail("tt-alb is internal: browsers cannot reach it.", PAGE.console, "The scheme cannot be changed. Create a new internet-facing ALB.");
        return zones.length >= 2 ? pass(`${a.State?.Code || ""} in ${zones.join(", ")}`) : fail(`tt-alb is in one zone (${zones.join("")}).`, PAGE.concept, "Edit subnets: add tt-public-b. One zone means one failure takes the site down.");
      },
    },
    {
      id: "s16.listener",
      title: "Port 80 forwards to tt-web-tg",
      run: async (ctx) => {
        const a = await alb(ctx);
        const tg = await targetGroup(ctx, "tt-web-tg");
        if (!a || !tg) return skip("needs tt-alb and tt-web-tg");
        const out = await ctx.aws(["elbv2", "describe-listeners", "--load-balancer-arn", a.LoadBalancerArn]);
        const l80 = (out.Listeners || []).find((l) => l.Port === 80);
        if (!l80) return fail("tt-alb has no listener on port 80.", PAGE.targets, "Listeners > Add listener: HTTP 80, forward to tt-web-tg.");
        const arns = (l80.DefaultActions || []).flatMap((x) => [x.TargetGroupArn, ...(x.ForwardConfig?.TargetGroups || []).map((t) => t.TargetGroupArn)]).filter(Boolean);
        return arns.includes(tg.TargetGroupArn) ? pass("HTTP 80 → tt-web-tg") : fail("The port 80 listener does not forward to tt-web-tg.", PAGE.targets, "Edit the listener's default action: forward to tt-web-tg.");
      },
    },
    {
      id: "s16.tg.health-check",
      title: "tt-web-tg checks /api/health",
      run: async (ctx) => {
        const tg = await targetGroup(ctx, "tt-web-tg");
        if (!tg) return fail("No target group named tt-web-tg.", PAGE.console, "Create it: instances, HTTP 80, tt-vpc, health check path /api/health.");
        return tg.HealthCheckPath === "/api/health"
          ? pass(`/api/health every ${tg.HealthCheckIntervalSeconds}s, healthy ${tg.HealthyThresholdCount}, unhealthy ${tg.UnhealthyThresholdCount}`)
          : fail(`tt-web-tg checks ${tg.HealthCheckPath}.`, PAGE.targets, "Health checks > Edit > path /api/health. It also checks the database, so a server that cannot reach it gets no users.");
      },
    },
    {
      id: "s16.tg.healthy",
      title: "Two or more healthy targets, in two zones",
      run: async (ctx) => {
        const tg = await targetGroup(ctx, "tt-web-tg");
        if (!tg) return skip("needs tt-web-tg");
        const all = await healthyTargets(ctx, tg);
        const healthy = all.filter((t) => t.TargetHealth?.State === "healthy");
        const zones = new Set(healthy.map((t) => t.Target?.AvailabilityZone).filter(Boolean));
        if (healthy.length < 2) {
          const why = all.filter((t) => t.TargetHealth?.State !== "healthy").map((t) => `${t.Target.Id}: ${t.TargetHealth.State}${t.TargetHealth.Reason ? ` (${t.TargetHealth.Reason})` : ""}`);
          return fail(`${healthy.length} healthy target(s). ${why.join("; ")}`, PAGE.wrong, "Target.FailedHealthChecks: test curl http://localhost/api/health on the server. Target.Timeout: tt-web-sg must allow HTTP from tt-alb-sg.");
        }
        return zones.size >= 2 || zones.size === 0 ? pass(`${healthy.length} healthy`) : fail("All healthy targets are in one zone.", PAGE.concept, "Put the second server in tt-public-b.");
      },
    },
    {
      id: "s16.sg.side-door",
      title: "Servers take HTTP only from tt-alb-sg",
      run: async (ctx) => {
        const web = await group(ctx, "tt-web-sg");
        const albSg = await group(ctx, "tt-alb-sg");
        if (!web || !albSg) return skip("needs tt-web-sg and tt-alb-sg");
        const http = flattenRules(web.IpPermissions || []).filter((r) => r.protocol === "all" || (r.from <= 80 && 80 <= r.to));
        const others = http.filter((r) => r.source !== albSg.GroupId);
        if (!http.some((r) => r.source === albSg.GroupId)) return fail("tt-web-sg has no HTTP rule from tt-alb-sg: the ALB cannot reach the servers.", PAGE.lab, "Add HTTP 80 with source tt-alb-sg.");
        if (others.length) {
          const names = await groupNames(ctx.aws, others.map((r) => r.source).filter((s) => s.startsWith("sg-")));
          return fail(`tt-web-sg also allows HTTP from ${others.map((r) => names[r.source] || r.source).join(", ")}: a side door around the load balancer.`, PAGE.lab, "Delete those rules. Users should only come through tt-alb.");
        }
        return pass("HTTP 80 from tt-alb-sg only");
      },
    },
    {
      id: "s16.sg.alb-open",
      title: "tt-alb-sg lets the world in on port 80",
      run: async (ctx) => {
        const albSg = await group(ctx, "tt-alb-sg");
        if (!albSg) return fail("No security group tt-alb-sg in tt-vpc.", PAGE.lab, "Create it with inbound HTTP 80 from 0.0.0.0/0.");
        const ok = flattenRules(albSg.IpPermissions || []).some((r) => isWorld(r.source) && r.from <= 80 && 80 <= r.to);
        return ok ? pass("HTTP 80 from 0.0.0.0/0") : fail("tt-alb-sg does not allow HTTP 80 from the internet.", PAGE.lab, "Add inbound HTTP 80 from 0.0.0.0/0 (stage 26 narrows it to CloudFront).");
      },
    },
    {
      id: "s16.http.through-alb",
      title: "The app answers through tt-alb",
      run: async (ctx) => {
        const a = await alb(ctx);
        if (!a) return skip("needs tt-alb");
        const res = await ctx.http(`http://${a.DNSName}/api/health`);
        return res.ok ? pass(`http://${a.DNSName}/api/health`) : fail(`http://${a.DNSName}/api/health answered ${res.status || res.error}.`, PAGE.wrong, "503: no healthy targets. 502: a target accepted the connection but the app failed. Timeout: tt-alb-sg.");
      },
    },
  ];
}
