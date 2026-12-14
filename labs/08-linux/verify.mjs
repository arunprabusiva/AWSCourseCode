// Stage 8 checks: tt-web-1 managed by Systems Manager, reached with no key and no port 22.
// Read-only: ec2, iam and ssm describe/get/list calls.
import { pass, fail, skip } from "../../tools/lab/checks/common.mjs";
import { instance, noOpenPorts } from "../07-ec2/verify.mjs";

const PAGE = { how: "s08-session-manager", lab: "s08-lab" };
const SSM_POLICY = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore";

async function profileRole(ctx) {
  if (!("role" in ctx.memo)) {
    const i = await instance(ctx);
    const arn = i?.IamInstanceProfile?.Arn;
    if (!arn) ctx.memo.role = null;
    else {
      const name = arn.split("/").pop();
      const out = await ctx.aws(["iam", "get-instance-profile", "--instance-profile-name", name]);
      ctx.memo.role = out.InstanceProfile?.Roles?.[0] || null;
    }
  }
  return ctx.memo.role;
}

export default function checks() {
  return [
    {
      id: "s08.instance.running",
      title: "tt-web-1 is running",
      run: async (ctx) => {
        const i = await instance(ctx);
        if (!i) return fail("No instance named tt-web-1.", PAGE.lab, "Stage 7 launches it.");
        return i.State.Name === "running" ? pass(i.InstanceId) : fail(`tt-web-1 is ${i.State.Name}.`, PAGE.lab, "Start it: Instance state > Start instance.");
      },
    },
    {
      id: "s08.profile.role",
      title: "Its instance profile carries tt-ec2-ssm-role",
      run: async (ctx) => {
        const i = await instance(ctx);
        if (!i) return skip("needs tt-web-1");
        const role = await profileRole(ctx);
        if (!role) return fail("tt-web-1 has no IAM role.", PAGE.how, "Actions > Security > Modify IAM role > tt-ec2-ssm-role (made in stage 3).");
        return role.RoleName === "tt-ec2-ssm-role"
          ? pass("tt-ec2-ssm-role")
          : fail(`tt-web-1 uses the role ${role.RoleName}.`, PAGE.how, "Use tt-ec2-ssm-role, so every lab server gets the same small set of permissions.");
      },
    },
    {
      id: "s08.profile.policy",
      title: "The role has AmazonSSMManagedInstanceCore",
      run: async (ctx) => {
        const role = await profileRole(ctx);
        if (!role) return skip("needs the role");
        const out = await ctx.aws(["iam", "list-attached-role-policies", "--role-name", role.RoleName]);
        return (out.AttachedPolicies || []).some((p) => p.PolicyArn === SSM_POLICY)
          ? pass("attached")
          : fail(`${role.RoleName} does not have AmazonSSMManagedInstanceCore.`, PAGE.how, "IAM > Roles > the role > Add permissions > Attach policies. Without it the agent cannot register.");
      },
    },
    {
      id: "s08.ssm.online",
      title: "Systems Manager sees it Online",
      run: async (ctx) => {
        const i = await instance(ctx);
        if (!i || i.State.Name !== "running") return skip("needs tt-web-1 running");
        const out = await ctx.aws(["ssm", "describe-instance-information", "--filters", `Key=InstanceIds,Values=${i.InstanceId}`]);
        const info = out.InstanceInformationList?.[0];
        if (!info) return fail("Systems Manager does not know tt-web-1 yet.", PAGE.how, "Check the role and the route to the internet (tt-public-a). After attaching a role it can take some minutes; reboot the server if it stays missing.");
        return info.PingStatus === "Online"
          ? pass(`Online, agent ${info.AgentVersion}`)
          : fail(`Systems Manager reports ${info.PingStatus}.`, PAGE.how, "The agent stopped answering: check the server is running and can reach the internet on HTTPS.");
      },
    },
    {
      id: "s08.ssm.session",
      title: "You have used Session Manager on it",
      run: async (ctx) => {
        const i = await instance(ctx);
        if (!i) return skip("needs tt-web-1");
        const out = await ctx.aws(["ssm", "describe-sessions", "--state", "History", "--filters", `key=Target,value=${i.InstanceId}`]);
        const n = (out.Sessions || []).length;
        return n
          ? pass(`${n} session(s) in history`)
          : fail("No finished Session Manager session to tt-web-1 yet.", PAGE.lab, "Connect > Session Manager > Connect, run a command, then exit. An open session counts once it ends.");
      },
    },
    noOpenPorts("s08.sg.no-ssh", [22], PAGE.how),
  ];
}
