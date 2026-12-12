// Stage 6 checks: security groups for Thendral Tasks.
// Read-only: every call is a describe-* call.
import {
  pass, fail, skip, warn, tag,
  findVpc, findSecurityGroup, defaultSecurityGroup,
  flattenRules, diffRules, describeRule, opensToWorld, isWorld,
} from "../../tools/lab/checks/common.mjs";

const PAGE = {
  concept: "s06-concept",
  how: "s06-how-it-works",
  console: "s06-console",
  cli: "s06-cli-iac",
  lab: "s06-lab",
  production: "s06-production",
};

async function vpc(ctx) {
  if (!("vpc" in ctx.memo)) ctx.memo.vpc = await findVpc(ctx.aws);
  return ctx.memo.vpc;
}
async function webSg(ctx) {
  const v = await vpc(ctx);
  if (!v) return null;
  if (!("web" in ctx.memo)) ctx.memo.web = await findSecurityGroup(ctx.aws, v.VpcId, "tt-web-sg");
  return ctx.memo.web;
}
async function dbSg(ctx) {
  const v = await vpc(ctx);
  if (!v) return null;
  if (!("db" in ctx.memo)) ctx.memo.db = await findSecurityGroup(ctx.aws, v.VpcId, "tt-db-sg");
  return ctx.memo.db;
}

const list = (rules, names) => rules.map((r) => describeRule(r, names)).join("; ");

export default function checks() {
  return [
    {
      id: "s06.vpc.found",
      title: "Your course VPC (tt-vpc) exists",
      run: async (ctx) => {
        const v = await vpc(ctx);
        return v
          ? pass(`tt-vpc found (${v.VpcId}, ${v.CidrBlock})`)
          : fail("No VPC tagged Name=tt-vpc in this Region.", "s05-lab", "Finish stage 5, or build its result with: lab checkpoint 05");
      },
    },
    {
      id: "s06.web-sg.exists",
      title: "Security group tt-web-sg exists in tt-vpc",
      run: async (ctx) => {
        if (!(await vpc(ctx))) return skip("needs tt-vpc");
        const sg = await webSg(ctx);
        return sg
          ? pass(`tt-web-sg found (${sg.GroupId})`)
          : fail("No security group named tt-web-sg in tt-vpc.", PAGE.console, "Create it in tt-vpc, not in the default VPC. The VPC is chosen when you create the group and cannot be changed later.");
      },
    },
    {
      id: "s06.web-sg.inbound",
      title: "tt-web-sg inbound rules match your variant card",
      run: async (ctx) => {
        const sg = await webSg(ctx);
        if (!sg) return skip("needs tt-web-sg");
        const expected = ctx.params.webInbound || [];
        const actual = flattenRules(sg.IpPermissions);
        const { missing, extra } = diffRules(actual, expected);
        if (!missing.length && !extra.length) return pass(`Inbound: ${list(actual)}`);
        const parts = [];
        if (missing.length) parts.push(`missing ${list(missing)}`);
        if (extra.length) parts.push(`not on your card ${list(extra)}`);
        return fail(`tt-web-sg inbound: ${parts.join("; ")}.`, PAGE.lab, "Compare each rule with your variant card (lab variant 6): port, protocol and source must match exactly.");
      },
    },
    {
      id: "s06.web-sg.no-ssh-world",
      title: "tt-web-sg does not open SSH (or everything) to the internet",
      run: async (ctx) => {
        const sg = await webSg(ctx);
        if (!sg) return skip("needs tt-web-sg");
        const open = flattenRules(sg.IpPermissions).filter((r) => opensToWorld(r, 22));
        return open.length
          ? fail(`Open to the whole internet: ${list(open)}.`, PAGE.production, "Remove that rule. Admin access goes through Session Manager (stage 8), which needs no inbound port at all.")
          : pass("No SSH or all-traffic rule from 0.0.0.0/0 or ::/0");
      },
    },
    {
      id: "s06.db-sg.exists",
      title: "Security group tt-db-sg exists in tt-vpc",
      run: async (ctx) => {
        if (!(await vpc(ctx))) return skip("needs tt-vpc");
        const sg = await dbSg(ctx);
        return sg
          ? pass(`tt-db-sg found (${sg.GroupId})`)
          : fail("No security group named tt-db-sg in tt-vpc.", PAGE.console);
      },
    },
    {
      id: "s06.db-sg.source-is-web",
      title: "tt-db-sg allows PostgreSQL only from tt-web-sg",
      run: async (ctx) => {
        const db = await dbSg(ctx);
        const web = await webSg(ctx);
        if (!db || !web) return skip("needs tt-db-sg and tt-web-sg");
        const names = { [web.GroupId]: "tt-web-sg", [db.GroupId]: "tt-db-sg" };
        const actual = flattenRules(db.IpPermissions);
        const expected = [{ protocol: "tcp", from: 5432, to: 5432, source: web.GroupId }];
        const { missing, extra } = diffRules(actual, expected);
        if (!missing.length && !extra.length) return pass("Inbound: TCP 5432 from tt-web-sg");
        if (actual.some((r) => r.from <= 5432 && 5432 <= r.to && !r.source.startsWith("sg-"))) {
          return fail(`tt-db-sg inbound: ${list(actual, names) || "none"}.`, PAGE.how,
            "Use the security group tt-web-sg as the source, not an IP range. Then any server that wears tt-web-sg can reach the database, and nothing else can.");
        }
        return fail(`tt-db-sg inbound: ${list(actual, names) || "none"}. Expected only TCP 5432 from tt-web-sg.`, PAGE.console);
      },
    },
    {
      id: "s06.tags",
      title: "Both groups are tagged Project=ThendralTasks and Stage=06",
      run: async (ctx) => {
        const groups = [await webSg(ctx), await dbSg(ctx)].filter(Boolean);
        if (groups.length < 2) return skip("needs both security groups");
        const wrong = groups.filter((g) => tag(g, "Project") !== "ThendralTasks" || !["06", "6"].includes(tag(g, "Stage")));
        return wrong.length
          ? fail(`Missing or wrong tags on ${wrong.map((g) => g.GroupName).join(", ")}.`, PAGE.lab, "Tags let lab cleanup and your bill find these resources. Add Project=ThendralTasks and Stage=06.")
          : pass("Tags OK on tt-web-sg and tt-db-sg");
      },
    },
    {
      id: "s06.default-sg-untouched",
      title: "The VPC's default security group is not open to the internet",
      run: async (ctx) => {
        const v = await vpc(ctx);
        if (!v) return skip("needs tt-vpc");
        const sg = await defaultSecurityGroup(ctx.aws, v.VpcId);
        if (!sg) return skip("default security group not visible");
        const open = flattenRules(sg.IpPermissions).filter((r) => isWorld(r.source));
        return open.length
          ? warn(`The default security group allows ${list(open)}. Anything launched without a chosen group gets this.`, PAGE.how)
          : pass("Default security group not opened");
      },
    },
  ];
}

// ------------------------------------------------------------ incident lab

async function incidentSg(ctx) {
  if (!("isg" in ctx.memo)) {
    const out = await ctx.aws(["ec2", "describe-security-groups", "--group-ids", ctx.outputs.SecurityGroupId]);
    ctx.memo.isg = out.SecurityGroups?.[0] || null;
  }
  return ctx.memo.isg;
}

function sgStillTight(ctx) {
  return {
    id: "s06.incident.sg-tight",
    title: "The test server's security group is still closed to everyone else",
    run: async () => {
      const sg = await incidentSg(ctx);
      if (!sg) return fail("The incident's security group is gone. Run lab cleanup 6 --breakfix and start again.");
      const rules = flattenRules(sg.IpPermissions);
      const world = rules.filter((r) => isWorld(r.source));
      if (world.length) {
        return fail(`Now open to the whole internet: ${list(world)}.`, "s06-breakfix",
          "That makes the page load, but it is not a fix: the ticket says only you may reach this server. Allow your own address only.");
      }
      const me = `${ctx.outputs.myIp}/32`;
      const ok = rules.some((r) => r.source === me && (r.protocol === "tcp" || r.protocol === "6") && r.from <= 80 && 80 <= r.to);
      return ok ? pass(`HTTP allowed from ${me} only`) : fail(`No rule allows TCP 80 from ${me}.`, "s06-breakfix");
    },
  };
}

function pageLoads(ctx) {
  return {
    id: "s06.incident.page",
    title: "The test page loads from here",
    run: async () => {
      const url = ctx.outputs.PageUrl;
      if (!url) return fail("No page address recorded. Run lab breakfix 6 again.");
      const answer = await ctx.http(url);
      if (answer.ok && /Thendral Tasks is up/.test(answer.body || "")) return pass(`${url} answered`);
      return fail(`${url} did not answer (${answer.error || `HTTP ${answer.status}`}).`, "s06-breakfix",
        "A timeout usually means a network rule drops the traffic; 'connection refused' means it arrived but nothing listens on that port.");
    },
  };
}

const scenarioChecks = {
  "wrong-port": (ctx) => [
    {
      id: "s06.incident.no-leftover-port",
      title: "The wrong rule was removed, not only a new one added",
      run: async () => {
        const sg = await incidentSg(ctx);
        const left = flattenRules(sg?.IpPermissions).filter((r) => r.from <= 8080 && 8080 <= r.to && r.from !== 80);
        return left.length ? warn(`Still allowed: ${list(left)}. Nothing listens there; remove rules you do not need.`) : pass("No unused port left open");
      },
    },
  ],
  "wrong-source": (ctx) => [
    {
      id: "s06.incident.no-leftover-source",
      title: "The mistyped address no longer has access",
      run: async () => {
        const sg = await incidentSg(ctx);
        const me = `${ctx.outputs.myIp}/32`;
        const other = flattenRules(sg?.IpPermissions).filter((r) => r.source !== me);
        return other.length ? warn(`Other sources still allowed: ${list(other)}. That address belongs to someone else.`) : pass("Only your address is allowed");
      },
    },
  ],
  "nacl-ephemeral": (ctx) => [
    {
      id: "s06.incident.nacl-kept",
      title: "The hardened network ACL is still in place, without allow-all rules",
      run: async () => {
        const out = await ctx.aws(["ec2", "describe-network-acls", "--filters", `Name=association.subnet-id,Values=${ctx.outputs.SubnetId}`]);
        const acl = out.NetworkAcls?.[0];
        if (!acl) return fail("No network ACL found for the test subnet.");
        if (acl.NetworkAclId !== ctx.outputs.NetworkAclId) {
          return fail("The subnet was moved to a different network ACL.", "s06-breakfix", "That bypasses the security team's rules instead of fixing them. Put the subnet back on tt-s06-incident-nacl and add the missing rule there.");
        }
        const allowAll = (acl.Entries || []).filter((e) => e.RuleAction === "allow" && e.Protocol === "-1" && e.CidrBlock === "0.0.0.0/0" && e.RuleNumber !== 32767);
        if (allowAll.length) return fail("A rule now allows all traffic. That removes the hardening.", "s06-breakfix", "Allow only what replies need: outbound TCP 1024–65535.");
        const me = `${ctx.outputs.myIp}/32`;
        const replies = (acl.Entries || []).some(
          (e) => e.Egress && e.RuleAction === "allow" && e.Protocol === "6" &&
            (e.CidrBlock === "0.0.0.0/0" || e.CidrBlock === me) &&
            e.PortRange && e.PortRange.From <= 32768 && e.PortRange.To >= 65535
        );
        return replies
          ? pass("Outbound replies to ephemeral ports are allowed; the rest of the hardening is kept")
          : fail("No outbound rule allows replies to the client's ephemeral ports (up to 65535).", "s06-breakfix", "Network ACLs are stateless: the reply needs its own outbound rule.");
      },
    },
  ],
  "no-route": (ctx) => [
    {
      id: "s06.incident.route",
      title: "The test subnet's route table sends internet traffic to the internet gateway",
      run: async () => {
        let out = await ctx.aws(["ec2", "describe-route-tables", "--filters", `Name=association.subnet-id,Values=${ctx.outputs.SubnetId}`]);
        let table = out.RouteTables?.[0];
        if (!table) {
          out = await ctx.aws(["ec2", "describe-route-tables", "--filters", `Name=vpc-id,Values=${ctx.outputs.VpcId}`, "Name=association.main,Values=true"]);
          table = out.RouteTables?.[0];
        }
        const route = (table?.Routes || []).find((r) => r.DestinationCidrBlock === "0.0.0.0/0" && String(r.GatewayId || "").startsWith("igw-") && r.State === "active");
        return route
          ? pass(`${tag(table, "Name") || table.RouteTableId}: 0.0.0.0/0 → ${route.GatewayId}`)
          : fail("The subnet's route table has no active 0.0.0.0/0 route to an internet gateway.", "s06-breakfix", "A public IP address alone is not enough: replies must find their way out through the internet gateway.");
      },
    },
  ],
};

export function breakfixChecks(ctx) {
  const extra = scenarioChecks[ctx.scenario]?.(ctx) || [];
  return [pageLoads(ctx), sgStillTight(ctx), ...extra];
}
