// Stage 20 checks: the test network exists as a stack, was rebuilt from its template, and has no drift.
// Run them BEFORE the final delete-stack. The Terraform lab is not checked: it ends with terraform
// destroy in another Region, so nothing is left to look at.
// Read-only: cloudformation and ec2 describe/list calls. It reads the last drift result; it starts no detection.
import { pass, fail, skip, warn, tag, orNull } from "../../tools/lab/checks/common.mjs";
import { tableFor, internetRoute } from "../05-network/verify.mjs";

const PAGE = { stacks: "s20-stacks", console: "s20-cfn-console", lab: "s20-cfn-lab", wrong: "s20-when-it-goes-wrong" };
const STACK = "tt-test-network";
const CIDR = "10.30.0.0/16";
const SUBNETS = ["tt-test-public-a", "tt-test-public-b", "tt-test-private-a", "tt-test-private-b"];

async function stack(ctx) {
  if (!("stack" in ctx.memo)) {
    // ValidationError is how CloudFormation says "Stack with id ... does not exist".
    const out = await orNull(ctx.aws, ["cloudformation", "describe-stacks", "--stack-name", STACK], ["ValidationError"]);
    ctx.memo.stack = out?.Stacks?.[0] || null;
  }
  return ctx.memo.stack;
}
async function network(ctx) {
  const vpcId = ((await stack(ctx))?.Outputs || []).find((o) => o.OutputKey === "VpcId")?.OutputValue;
  if (!vpcId) return null;
  const subnets = await ctx.aws(["ec2", "describe-subnets", "--filters", `Name=vpc-id,Values=${vpcId}`]);
  const tables = await ctx.aws(["ec2", "describe-route-tables", "--filters", `Name=vpc-id,Values=${vpcId}`]);
  return { subnets: Object.fromEntries((subnets.Subnets || []).map((s) => [tag(s, "Name"), s])), tables: tables.RouteTables || [] };
}

export default function checks() {
  return [
    {
      id: "s20.stack.complete",
      title: `${STACK} is complete`,
      run: async (ctx) => {
        const s = await stack(ctx);
        if (!s) return fail(`No stack ${STACK} in this Region.`, PAGE.lab, "Create it from infra/cloudformation/network.yaml. Verify after the rebuild, before the final delete-stack.");
        return ["CREATE_COMPLETE", "UPDATE_COMPLETE"].includes(s.StackStatus)
          ? pass(s.StackStatus)
          : fail(`${STACK} is ${s.StackStatus}.`, PAGE.wrong, "Events tab: the earliest FAILED event is the cause. If the status ends in _IN_PROGRESS, wait.");
      },
    },
    {
      id: "s20.stack.parameters",
      title: `It is the test environment, with the range ${CIDR}`,
      run: async (ctx) => {
        const s = await stack(ctx);
        if (!s) return skip(`needs ${STACK}`);
        const p = Object.fromEntries((s.Parameters || []).map((x) => [x.ParameterKey, x.ParameterValue]));
        return p.EnvName === "test" && p.VpcCidr === CIDR
          ? pass(`EnvName=test, VpcCidr=${CIDR}`)
          : fail(`EnvName=${p.EnvName}, VpcCidr=${p.VpcCidr}.`, PAGE.stacks, `The lab only previews a new range, because executing it replaces the whole network. Delete the stack and create it with EnvName=test and VpcCidr=${CIDR}.`);
      },
    },
    {
      id: "s20.stack.rebuilt",
      title: "You deleted and rebuilt it at least once",
      run: async (ctx) => {
        const out = await ctx.aws(["cloudformation", "list-stacks", "--stack-status-filter", "DELETE_COMPLETE"]);
        const n = (out.StackSummaries || []).filter((s) => s.StackName === STACK).length;
        return n
          ? pass(`${n} earlier version(s) deleted`)
          : fail(`${STACK} was not deleted in the last 90 days, so the rebuild is not proven.`, PAGE.lab, `aws cloudformation delete-stack --stack-name ${STACK}, wait for DELETE_COMPLETE, then create it again and time it.`);
      },
    },
    {
      id: "s20.changesets.none",
      title: "No change set is waiting",
      run: async (ctx) => {
        if (!(await stack(ctx))) return skip(`needs ${STACK}`);
        const out = await ctx.aws(["cloudformation", "list-change-sets", "--stack-name", STACK]);
        const open = (out.Summaries || []).map((c) => c.ChangeSetName);
        return open.length
          ? warn(`Still there: ${open.join(", ")}. Execute a change set or delete it, so nobody runs an old one by mistake.`, PAGE.console)
          : pass("none");
      },
    },
    {
      id: "s20.stack.no-drift",
      title: "No known drift",
      run: async (ctx) => {
        const s = await stack(ctx);
        if (!s) return skip(`needs ${STACK}`);
        const status = s.DriftInformation?.StackDriftStatus;
        if (status === "DRIFTED") return fail("The last drift detection found a manual change.", PAGE.stacks, "Stack actions > View drift results. Put the setting back, then Detect drift again: it must say IN_SYNC.");
        return pass(status === "IN_SYNC" ? "IN_SYNC" : "not checked since the rebuild; the next check compares the network itself");
      },
    },
    {
      id: "s20.network.shape",
      title: "Four subnets in two zones; only the public ones reach the internet",
      run: async (ctx) => {
        const net = await network(ctx);
        if (!net) return skip(`needs ${STACK} with its VpcId output`);
        const missing = SUBNETS.filter((n) => !net.subnets[n]);
        if (missing.length) return fail(`Missing: ${missing.join(", ")}.`, PAGE.stacks, "Someone deleted or renamed it by hand. Delete the stack and create it again.");
        const problems = [];
        for (const tier of ["public", "private"]) {
          const pair = ["a", "b"].map((z) => net.subnets[`tt-test-${tier}-${z}`]);
          if (pair[0].AvailabilityZone === pair[1].AvailabilityZone) problems.push(`both ${tier} subnets are in ${pair[0].AvailabilityZone}`);
          for (const s of pair) {
            const open = !!internetRoute(tableFor(net.tables, s.SubnetId));
            if (open !== (tier === "public")) problems.push(`${tag(s, "Name")} has ${open ? "a" : "no"} route to the internet gateway`);
            if (tier === "public" && !s.MapPublicIpOnLaunch) problems.push(`${tag(s, "Name")} does not assign public IPv4 addresses`);
          }
        }
        return problems.length
          ? fail(`${problems.join("; ")}.`, PAGE.stacks, "The template says otherwise: this is drift. Put the setting back, or rebuild the stack.")
          : pass("as in the template");
      },
    },
  ];
}
