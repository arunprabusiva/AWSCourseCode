// Stage 7 checks: tt-web-1, the first server.
// Read-only: describe-* calls, and one HTTP request to the server's public address.
import { pass, fail, skip, warn, tag, findVpc, findInstance, findSecurityGroup, rulesForPorts, tagProblems, describeRule } from "../../tools/lab/checks/common.mjs";

const PAGE = { concept: "module-04-elastic-cloud", console: "module-05-mastering-ec2", cli: "s07-cli-launch", lab: "s07-lab" };
const FREE_TIER = ["t3.micro", "t2.micro"];

export async function instance(ctx) {
  if (!("instance" in ctx.memo)) ctx.memo.instance = await findInstance(ctx.aws, "tt-web-1");
  return ctx.memo.instance;
}
async function webSg(ctx) {
  if (!("webSg" in ctx.memo)) {
    const vpc = await findVpc(ctx.aws);
    ctx.memo.webSg = vpc ? await findSecurityGroup(ctx.aws, vpc.VpcId, "tt-web-sg") : null;
  }
  return ctx.memo.webSg;
}

/** The "no SSH" check, shared with stages 8 and 10. */
export function noOpenPorts(id, ports, pageKey) {
  return {
    id,
    title: `tt-web-sg has no inbound rule for port${ports.length > 1 ? "s" : ""} ${ports.join(", ")}`,
    run: async (ctx) => {
      const sg = await webSg(ctx);
      if (!sg) return skip("needs tt-web-sg in tt-vpc");
      const open = rulesForPorts(sg, ports);
      return open.length
        ? fail(`tt-web-sg allows ${open.map((r) => describeRule(r)).join("; ")}.`, pageKey, "Remove the rule. Session Manager reaches the server with no inbound port at all, and the API and database must never be reachable from outside.")
        : pass("none");
    },
  };
}

export default function checks() {
  return [
    {
      id: "s07.instance.found",
      title: "tt-web-1 exists and is not terminated",
      run: async (ctx) => {
        const i = await instance(ctx);
        return i
          ? pass(`${i.InstanceId}, ${i.State.Name}`)
          : fail("No instance named tt-web-1 (pending, running or stopped) in this Region.", PAGE.lab, "Launch it with the Name tag tt-web-1, in the Region you chose at lab init.");
      },
    },
    {
      id: "s07.instance.placement",
      title: "It runs in tt-public-a, inside tt-vpc",
      run: async (ctx) => {
        const i = await instance(ctx);
        if (!i) return skip("needs tt-web-1");
        const out = await ctx.aws(["ec2", "describe-subnets", "--subnet-ids", i.SubnetId]);
        const name = tag(out.Subnets?.[0], "Name");
        return name === "tt-public-a"
          ? pass(`${i.SubnetId} (tt-public-a)`)
          : fail(`tt-web-1 is in ${name || i.SubnetId}, not tt-public-a.`, PAGE.console, "A server's subnet cannot be changed. Terminate it and launch again in tt-public-a.");
      },
    },
    {
      id: "s07.instance.type",
      title: "A Free Tier instance type",
      run: async (ctx) => {
        const i = await instance(ctx);
        if (!i) return skip("needs tt-web-1");
        return FREE_TIER.includes(i.InstanceType)
          ? pass(i.InstanceType)
          : warn(`tt-web-1 is ${i.InstanceType}, which may be billed every hour. The course uses the type the console marks Free tier eligible.`, PAGE.console);
      },
    },
    {
      id: "s07.instance.imdsv2",
      title: "Instance metadata needs IMDSv2 tokens",
      run: async (ctx) => {
        const i = await instance(ctx);
        if (!i) return skip("needs tt-web-1");
        return i.MetadataOptions?.HttpTokens === "required"
          ? pass("HttpTokens required")
          : fail("IMDSv1 is still allowed on tt-web-1.", PAGE.concept, "Actions > Instance settings > Modify instance metadata options > IMDSv2 Required. It blocks a common way of stealing a server's credentials.");
      },
    },
    {
      id: "s07.instance.security-group",
      title: "Only tt-web-sg is attached",
      run: async (ctx) => {
        const i = await instance(ctx);
        if (!i) return skip("needs tt-web-1");
        const names = (i.SecurityGroups || []).map((g) => g.GroupName);
        return names.length === 1 && names[0] === "tt-web-sg"
          ? pass("tt-web-sg")
          : fail(`tt-web-1 has ${names.join(", ") || "no security group"}.`, PAGE.console, "Actions > Security > Change security groups: keep only tt-web-sg. The launch wizard's own group (launch-wizard-N) usually opens SSH to the world.");
      },
    },
    {
      id: "s07.instance.tags",
      title: "Tagged Project=ThendralTasks and Stage=07",
      run: async (ctx) => {
        const i = await instance(ctx);
        if (!i) return skip("needs tt-web-1");
        const problems = tagProblems(i, 7);
        return problems.length
          ? fail(problems.join("; ") + ".", PAGE.console, "Tags tab > Manage tags. lab cleanup and your bill use them.")
          : pass("Project=ThendralTasks, Stage=07");
      },
    },
    noOpenPorts("s07.sg.no-ssh", [22], PAGE.concept),
    {
      id: "s07.http.placeholder",
      title: "The page answers on port 80 at the public address",
      run: async (ctx) => {
        const i = await instance(ctx);
        if (!i) return skip("needs tt-web-1");
        if (i.State.Name !== "running") return skip(`tt-web-1 is ${i.State.Name}; start it to test the page`);
        if (!i.PublicIpAddress) return fail("tt-web-1 has no public IPv4 address.", PAGE.console, "Launch it in tt-public-a with auto-assign public IP on (stage 5 set that on the subnet).");
        const res = await ctx.http(`http://${i.PublicIpAddress}/`);
        return res.ok
          ? pass(`http://${i.PublicIpAddress}/ answered ${res.status}`)
          : fail(`http://${i.PublicIpAddress}/ did not answer (${res.status || res.error}).`, PAGE.lab, "Check tt-web-sg allows HTTP 80, and that the user data installed and started Nginx (Actions > Monitor and troubleshoot > Get system log).");
      },
    },
  ];
}
