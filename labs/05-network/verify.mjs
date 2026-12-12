// Stage 5 checks: the Thendral Tasks network (tt-vpc).
// Read-only: every call is a describe-* call.
import { pass, fail, skip, tag, findVpc } from "../../tools/lab/checks/common.mjs";

const PAGE = { concept: "module-17-vpc", routes: "s05-concept", lab: "s05-lab" };
const SUBNETS = {
  "tt-public-a": { tier: "public", index: 0 },
  "tt-public-b": { tier: "public", index: 1 },
  "tt-private-a": { tier: "private", index: 2 },
  "tt-private-b": { tier: "private", index: 3 },
};

async function vpc(ctx) {
  if (!("vpc" in ctx.memo)) ctx.memo.vpc = await findVpc(ctx.aws);
  return ctx.memo.vpc;
}
async function subnets(ctx) {
  const v = await vpc(ctx);
  if (!v) return null;
  if (!ctx.memo.subnets) {
    const out = await ctx.aws(["ec2", "describe-subnets", "--filters", `Name=vpc-id,Values=${v.VpcId}`]);
    ctx.memo.subnets = Object.fromEntries((out.Subnets || []).map((s) => [tag(s, "Name"), s]).filter(([n]) => n));
  }
  return ctx.memo.subnets;
}
async function routeTables(ctx) {
  const v = await vpc(ctx);
  if (!ctx.memo.tables) {
    const out = await ctx.aws(["ec2", "describe-route-tables", "--filters", `Name=vpc-id,Values=${v.VpcId}`]);
    ctx.memo.tables = out.RouteTables || [];
  }
  return ctx.memo.tables;
}
async function igw(ctx) {
  const v = await vpc(ctx);
  if (!("igw" in ctx.memo)) {
    const out = await ctx.aws(["ec2", "describe-internet-gateways", "--filters", `Name=attachment.vpc-id,Values=${v.VpcId}`]);
    ctx.memo.igw = out.InternetGateways?.[0] || null;
  }
  return ctx.memo.igw;
}

/** The route table a subnet really uses: its explicit association, else the VPC's main table. */
export function tableFor(tables, subnetId) {
  return tables.find((t) => (t.Associations || []).some((a) => a.SubnetId === subnetId))
    || tables.find((t) => (t.Associations || []).some((a) => a.Main));
}
export const internetRoute = (table) =>
  (table?.Routes || []).find((r) => r.DestinationCidrBlock === "0.0.0.0/0" && (r.GatewayId || "").startsWith("igw-"));

export const expectedCidr = (prefix, index) => `${prefix}.${index}.0/24`;

export default function checks() {
  return [
    {
      id: "s05.vpc.found",
      title: "tt-vpc exists with the IPv4 range on your card",
      run: async (ctx) => {
        const v = await vpc(ctx);
        if (!v) return fail("No VPC tagged Name=tt-vpc in this Region.", PAGE.lab, "Create the VPC with the Name tag tt-vpc, in the Region you chose at lab init.");
        return v.CidrBlock === ctx.params.vpcCidr
          ? pass(`tt-vpc ${v.VpcId}, ${v.CidrBlock}`)
          : fail(`tt-vpc uses ${v.CidrBlock}; your card says ${ctx.params.vpcCidr}.`, PAGE.lab, "A VPC's main range cannot be changed. Delete this VPC and create it again with the range on your card.");
      },
    },
    {
      id: "s05.vpc.dns",
      title: "DNS hostnames are on (servers get names, not only addresses)",
      run: async (ctx) => {
        const v = await vpc(ctx);
        if (!v) return skip("needs tt-vpc");
        const out = await ctx.aws(["ec2", "describe-vpc-attribute", "--vpc-id", v.VpcId, "--attribute", "enableDnsHostnames"]);
        return out.EnableDnsHostnames?.Value
          ? pass("enableDnsHostnames is on")
          : fail("DNS hostnames are off for tt-vpc.", PAGE.concept, "VPC > Actions > Edit VPC settings > Enable DNS hostnames. Later stages (RDS, Session Manager) rely on it.");
      },
    },
    {
      id: "s05.subnets.exist",
      title: "Four subnets with the names and ranges on your card",
      run: async (ctx) => {
        const all = await subnets(ctx);
        if (!all) return skip("needs tt-vpc");
        const problems = [];
        for (const [name, { index }] of Object.entries(SUBNETS)) {
          const s = all[name];
          const want = expectedCidr(ctx.params.prefix, index);
          if (!s) problems.push(`${name} is missing`);
          else if (s.CidrBlock !== want) problems.push(`${name} is ${s.CidrBlock}, card says ${want}`);
        }
        return problems.length
          ? fail(problems.join("; ") + ".", PAGE.lab, "Subnet names come from the Name tag. A subnet's range cannot be changed: delete and recreate a wrong one.")
          : pass("tt-public-a, tt-public-b, tt-private-a, tt-private-b");
      },
    },
    {
      id: "s05.subnets.two-azs",
      title: "Each pair spans two Availability Zones",
      run: async (ctx) => {
        const all = await subnets(ctx);
        if (!all || Object.keys(SUBNETS).some((n) => !all[n])) return skip("needs all four subnets");
        const bad = ["public", "private"].filter((t) => all[`tt-${t}-a`].AvailabilityZone === all[`tt-${t}-b`].AvailabilityZone);
        return bad.length
          ? fail(`The ${bad.join(" and ")} subnets are both in one Availability Zone.`, PAGE.concept, "If that zone has a problem, both go down. Recreate the -b subnet in a second zone.")
          : pass(`public: ${all["tt-public-a"].AvailabilityZone} + ${all["tt-public-b"].AvailabilityZone}; private: ${all["tt-private-a"].AvailabilityZone} + ${all["tt-private-b"].AvailabilityZone}`);
      },
    },
    {
      id: "s05.igw.attached",
      title: "An internet gateway is attached to tt-vpc",
      run: async (ctx) => {
        if (!(await vpc(ctx))) return skip("needs tt-vpc");
        const g = await igw(ctx);
        return g
          ? pass(`${tag(g, "Name") || "(no Name tag)"} ${g.InternetGatewayId}`)
          : fail("No internet gateway is attached to tt-vpc.", PAGE.routes, "Create tt-igw, then Actions > Attach to VPC. Creating it is not enough: it must be attached.");
      },
    },
    {
      id: "s05.routes.public",
      title: "Public subnets send internet traffic (0.0.0.0/0) to the internet gateway",
      run: async (ctx) => {
        const all = await subnets(ctx);
        if (!all || !all["tt-public-a"] || !all["tt-public-b"]) return skip("needs the public subnets");
        const tables = await routeTables(ctx);
        const missing = ["tt-public-a", "tt-public-b"].filter((n) => !internetRoute(tableFor(tables, all[n].SubnetId)));
        return missing.length
          ? fail(`${missing.join(" and ")} have no route 0.0.0.0/0 to an internet gateway.`, PAGE.routes, "In tt-public-rt add the route 0.0.0.0/0 → tt-igw, then associate both public subnets with tt-public-rt (Subnet associations tab).")
          : pass("both public subnets route 0.0.0.0/0 to the internet gateway");
      },
    },
    {
      id: "s05.routes.private",
      title: "Private subnets have no route to the internet gateway",
      run: async (ctx) => {
        const all = await subnets(ctx);
        if (!all || !all["tt-private-a"] || !all["tt-private-b"]) return skip("needs the private subnets");
        const tables = await routeTables(ctx);
        const open = ["tt-private-a", "tt-private-b"].filter((n) => internetRoute(tableFor(tables, all[n].SubnetId)));
        return open.length
          ? fail(`${open.join(" and ")} can reach the internet gateway, so they are public in all but name.`, PAGE.routes, "Most often the main route table got the 0.0.0.0/0 route. Keep the main table local-only and put the internet route in tt-public-rt instead.")
          : pass("private subnets only route inside the VPC");
      },
    },
    {
      id: "s05.public-ip",
      title: "Public subnets give new servers a public IPv4 address",
      run: async (ctx) => {
        const all = await subnets(ctx);
        if (!all || !all["tt-public-a"] || !all["tt-public-b"]) return skip("needs the public subnets");
        const off = ["tt-public-a", "tt-public-b"].filter((n) => !all[n].MapPublicIpOnLaunch);
        return off.length
          ? fail(`${off.join(" and ")} do not assign public IPv4 addresses.`, PAGE.lab, "Subnet > Actions > Edit subnet settings > Enable auto-assign public IPv4 address. Public IPv4 addresses are billed per hour while in use; the stage 7 server uses one.")
          : pass("auto-assign public IPv4 is on for both public subnets");
      },
    },
  ];
}
