// Stage 11 checks: the test environment in three tiers; only the web tier faces the internet.
// Read-only: ec2 describe calls and one HTTP request to tt-test-web.
import { pass, fail, skip, findInstance, findVpc, findSecurityGroup, flattenRules, isWorld, groupNames } from "../../tools/lab/checks/common.mjs";

const PAGE = { tiers: "s11-tiers", envs: "s11-environments", console: "s11-console-tour", lab: "s11-lab", wrong: "s11-when-it-goes-wrong" };

async function sg(ctx, name) {
  ctx.memo.sg ??= {};
  if (!(name in ctx.memo.sg)) {
    const vpc = await findVpc(ctx.aws);
    ctx.memo.sg[name] = vpc ? await findSecurityGroup(ctx.aws, vpc.VpcId, name) : null;
  }
  return ctx.memo.sg[name];
}

export default function checks() {
  return [
    ...["tt-test-api", "tt-test-db"].map((name) => ({
      id: `s11.${name.replace(/^tt-test-/, "")}.private`,
      title: `${name} has no public address`,
      run: async (ctx) => {
        const i = await findInstance(ctx.aws, name);
        if (!i) return fail(`No instance named ${name}.`, PAGE.lab, "Launch it in tt-private-a as in the lab.");
        return i.PublicIpAddress
          ? fail(`${name} has the public address ${i.PublicIpAddress}.`, PAGE.tiers, "Terminate it and launch again in tt-private-a with auto-assign public IP disabled; an address cannot be removed from a running instance's primary interface.")
          : pass(`private ${i.PrivateIpAddress}`);
      },
    })),
    {
      id: "s11.route.private",
      title: "tt-private-rt has no route to the internet",
      run: async (ctx) => {
        const out = await ctx.aws(["ec2", "describe-route-tables", "--filters", "Name=tag:Name,Values=tt-private-rt"]);
        const rt = out.RouteTables?.[0];
        if (!rt) return fail("No route table named tt-private-rt.", PAGE.lab);
        const def = (rt.Routes || []).find((r) => r.DestinationCidrBlock === "0.0.0.0/0");
        if (def) return fail(`tt-private-rt sends 0.0.0.0/0 to ${def.GatewayId || def.NatGatewayId}.`, PAGE.tiers, "Delete that route: the private tiers reach AWS through the S3 endpoint and Session Manager, not the internet.");
        const assoc = (rt.Associations || []).filter((a) => a.SubnetId).length;
        return assoc ? pass(`no default route, ${assoc} subnet(s)`) : fail("tt-private-rt is associated with no subnet, so the private subnets use the main table.", PAGE.lab, "Subnet associations → Edit: tt-private-a and tt-private-b.");
      },
    },
    {
      id: "s11.sg.db",
      title: "tt-db-sg allows only 5432 from tt-api-sg and 22 from tt-eice-sg",
      run: async (ctx) => {
        const db = await sg(ctx, "tt-db-sg");
        const api = await sg(ctx, "tt-api-sg");
        const eice = await sg(ctx, "tt-eice-sg");
        if (!db || !api) return skip("needs tt-db-sg and tt-api-sg in tt-vpc");
        const allowed = (r) => (r.source === api.GroupId && r.from === 5432 && r.to === 5432) || (eice && r.source === eice.GroupId && r.from === 22 && r.to === 22);
        const extra = flattenRules(db.IpPermissions || []).filter((r) => !allowed(r));
        if (!extra.length) return pass("5432 from tt-api-sg, 22 from tt-eice-sg");
        const names = await groupNames(ctx.aws, extra.map((r) => r.source).filter((s) => s.startsWith("sg-")));
        return fail(`tt-db-sg also allows ${extra.map((r) => `${r.protocol === "all" ? "all traffic" : r.from === r.to ? r.from : `${r.from}-${r.to}`} from ${names[r.source] || r.source}`).join(", ")}.`, PAGE.tiers, "Only the API tier talks to the database; the web tier never does. Delete the other rules.");
      },
    },
    {
      id: "s11.sg.api",
      title: "tt-api-sg is not open to the internet",
      run: async (ctx) => {
        const api = await sg(ctx, "tt-api-sg");
        if (!api) return fail("No security group tt-api-sg in tt-vpc.", PAGE.lab);
        const open = flattenRules(api.IpPermissions || []).filter((r) => isWorld(r.source));
        return open.length ? fail(`tt-api-sg allows ${open.map((r) => r.from).join(", ")} from anywhere.`, PAGE.tiers, "Allow 3000 from tt-web-sg only.") : pass("no rule from anywhere");
      },
    },
    {
      id: "s11.http.web",
      title: "The app answers through tt-test-web with PostgreSQL",
      run: async (ctx) => {
        const i = await findInstance(ctx.aws, "tt-test-web");
        if (!i || i.State?.Name !== "running" || !i.PublicIpAddress) return skip("needs tt-test-web running with a public address");
        const res = await ctx.http(`http://${i.PublicIpAddress}/api/info`);
        let info = null;
        try { info = res.ok ? JSON.parse(res.body) : null; } catch { /* not JSON */ }
        if (!info) return fail(`http://${i.PublicIpAddress}/api/info answered ${res.status || res.error}.`, PAGE.wrong, "502: Nginx on tt-test-web cannot reach tt-test-api:3000 (tt-api-sg, or the API is down).");
        return info.storage === "postgres" ? pass(`environment ${info.environment || "?"}, postgres`) : fail(`storage is ${info.storage}.`, PAGE.wrong, "The API cannot reach tt-test-db: check DATABASE_URL and tt-db-sg.");
      },
    },
  ];
}
