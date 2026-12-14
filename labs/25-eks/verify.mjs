// Stage 25 checks run AFTER the lab's own clean-up: EKS is billed by the hour, so the check is that
// nothing is left. The lab itself (pods, Ingress) is checked by hand with kubectl.
// Read-only: eks, cloudformation and ec2 describe calls.
import { pass, fail, orNull } from "../../tools/lab/checks/common.mjs";

const PAGE = { eks: "module-29-eks", lab: "s25-lab", wrong: "s25-when-it-goes-wrong" };
const CLUSTER = "tt-eks";

export default function checks() {
  return [
    {
      id: "s25.cluster.deleted",
      title: "tt-eks is deleted",
      run: async (ctx) => {
        const c = await orNull(ctx.aws, ["eks", "describe-cluster", "--name", CLUSTER], ["ResourceNotFoundException"]);
        if (!c) return pass("no cluster");
        return fail(`tt-eks still exists (${c.cluster?.status}). The control plane alone is billed every hour, plus its nodes and NAT gateway.`, PAGE.lab, "Delete the Ingress and workloads first (kubectl delete -f k8s/ …), then: eksctl delete cluster --name tt-eks --wait.");
      },
    },
    {
      id: "s25.stacks.deleted",
      title: "No eksctl stacks are left",
      run: async (ctx) => {
        const out = await ctx.aws(["cloudformation", "list-stacks", "--stack-status-filter", "CREATE_COMPLETE", "UPDATE_COMPLETE", "DELETE_FAILED", "ROLLBACK_COMPLETE", "CREATE_IN_PROGRESS", "DELETE_IN_PROGRESS"]);
        const left = (out.StackSummaries || []).filter((s) => s.StackName.startsWith(`eksctl-${CLUSTER}-`));
        if (!left.length) return pass("none");
        const failed = left.filter((s) => s.StackStatus === "DELETE_FAILED");
        return fail(`${left.map((s) => `${s.StackName} (${s.StackStatus})`).join(", ")}.`, PAGE.wrong, failed.length ? "DELETE_FAILED usually means a load balancer or network interface from the Ingress still uses the VPC: delete it in EC2, then delete the stack again." : "Wait for the deletion to finish, then verify again.");
      },
    },
    {
      id: "s25.nat.deleted",
      title: "No NAT gateway from the cluster's VPC is left",
      run: async (ctx) => {
        const out = await ctx.aws(["ec2", "describe-nat-gateways", "--filter", `Name=tag:alpha.eksctl.io/cluster-name,Values=${CLUSTER}`, "Name=state,Values=pending,available"]);
        const nat = out.NatGateways || [];
        return nat.length ? fail(`${nat.map((n) => n.NatGatewayId).join(", ")} still running, billed every hour.`, PAGE.wrong, "Delete it in VPC → NAT gateways, then release its Elastic IP.") : pass("none");
      },
    },
    {
      id: "s25.volumes.deleted",
      title: "No leftover EBS volumes from the cluster",
      run: async (ctx) => {
        const out = await ctx.aws(["ec2", "describe-volumes", "--filters", `Name=tag:eks:cluster-name,Values=${CLUSTER}`, "Name=status,Values=available"]);
        const vols = out.Volumes || [];
        return vols.length ? fail(`${vols.length} unattached volume(s) from the PostgreSQL claim: ${vols.map((v) => `${v.VolumeId} ${v.Size} GiB`).join(", ")}.`, PAGE.wrong, "Delete them in EC2 → Volumes once you no longer need the data. Storage is billed until then.") : pass("none");
      },
    },
  ];
}
