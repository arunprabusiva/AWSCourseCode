// Stage 3 checks: your own sign-in with MFA, a read-only group, and the role the servers will wear.
// Read-only: sts and iam get/list calls, and the policy simulator (it only evaluates policies).
import { pass, fail, skip, warn, orNull, statements, tag } from "../../tools/lab/checks/common.mjs";

const PAGE = { console: "s03-console-tour", roles: "s03-iam-roles", policies: "s03-policies", lab: "s03-iam-lab" };
const READ_ONLY = "arn:aws:iam::aws:policy/ReadOnlyAccess";
const SSM_POLICY = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore";
const USER = "karthik-demo";
const ROLE = "tt-ec2-ssm-role";

async function once(ctx, key, args) {
  if (!(key in ctx.memo)) ctx.memo[key] = await orNull(ctx.aws, args, ["NoSuchEntity"]);
  return ctx.memo[key];
}
const group = (ctx) => once(ctx, "group", ["iam", "get-group", "--group-name", "tt-readonly"]);
const user = (ctx) => once(ctx, "user", ["iam", "get-user", "--user-name", USER]);
const role = (ctx) => once(ctx, "role", ["iam", "get-role", "--role-name", ROLE]);

export default function checks() {
  return [
    {
      id: "s03.you.mfa",
      title: "You work as yourself, with MFA, not as root",
      run: async (ctx) => {
        const { Arn = "" } = await ctx.aws(["sts", "get-caller-identity"]);
        if (/:root$/.test(Arn)) return fail("You are signed in as root.", PAGE.console, "Sign out, and sign in as your own admin user.");
        const name = Arn.match(/:user\/(?:.*\/)?([^/]+)$/)?.[1];
        if (!name) return pass("signed in through a role (temporary credentials)");
        const out = await ctx.aws(["iam", "list-mfa-devices", "--user-name", name]);
        return (out.MFADevices || []).length
          ? pass(`${name}, MFA on`)
          : fail(`Your user ${name} has no MFA device.`, PAGE.console, "Account menu > Security credentials > Assign MFA device.");
      },
    },
    {
      id: "s03.group.read-only",
      title: "tt-readonly gives ReadOnlyAccess and nothing more",
      run: async (ctx) => {
        if (!(await group(ctx))) return fail("No IAM group named tt-readonly.", PAGE.lab, "IAM > User groups > Create group, with the AWS managed policy ReadOnlyAccess.");
        const attached = (await ctx.aws(["iam", "list-attached-group-policies", "--group-name", "tt-readonly"])).AttachedPolicies || [];
        if (!attached.some((p) => p.PolicyArn === READ_ONLY)) return fail("tt-readonly does not have ReadOnlyAccess.", PAGE.lab, "User groups > tt-readonly > Permissions > Add permissions > Attach policies.");
        const extra = attached.filter((p) => p.PolicyArn !== READ_ONLY).map((p) => p.PolicyName || p.PolicyArn);
        return extra.length
          ? fail(`tt-readonly also has ${extra.join(", ")}, so its members can do more than read.`, PAGE.policies, "Remove the extra policies from the group.")
          : pass("ReadOnlyAccess only");
      },
    },
    {
      id: "s03.user.member",
      title: `${USER} gets access from the group`,
      run: async (ctx) => {
        if (!(await user(ctx))) return warn(`No user ${USER}. That is fine if you deleted it after the lab; otherwise create it and add it to tt-readonly.`, PAGE.lab);
        const g = await group(ctx);
        if (!g) return skip("needs tt-readonly");
        return (g.Users || []).some((u) => u.UserName === USER)
          ? pass("member of tt-readonly")
          : fail(`${USER} is not in tt-readonly.`, PAGE.lab, `Users > ${USER} > Groups > Add user to groups.`);
      },
    },
    {
      id: "s03.user.simulated",
      title: `${USER} may look at instances but not terminate them`,
      run: async (ctx) => {
        const u = await user(ctx);
        if (!u) return skip(`needs ${USER}`);
        const out = await ctx.aws(["iam", "simulate-principal-policy", "--policy-source-arn", u.User.Arn, "--action-names", "ec2:DescribeInstances", "ec2:TerminateInstances"]);
        const decision = Object.fromEntries((out.EvaluationResults || []).map((r) => [r.EvalActionName, r.EvalDecision]));
        if (decision["ec2:DescribeInstances"] !== "allowed") return fail(`${USER} cannot look at instances (${decision["ec2:DescribeInstances"]}).`, PAGE.lab, "The permission comes from ReadOnlyAccess on tt-readonly: check the group and the membership.");
        return decision["ec2:TerminateInstances"] === "allowed"
          ? fail(`${USER} can terminate instances.`, PAGE.policies, "Remove policies attached to the user directly, and other groups: only tt-readonly should give access.")
          : pass(`DescribeInstances allowed, TerminateInstances ${decision["ec2:TerminateInstances"]}`);
      },
    },
    {
      id: "s03.role.trust",
      title: `${ROLE} can be worn only by EC2`,
      run: async (ctx) => {
        const r = await role(ctx);
        if (!r) return fail(`No role named ${ROLE}.`, PAGE.lab, "IAM > Roles > Create role: AWS service, EC2, with AmazonSSMManagedInstanceCore. Stages 7 and 8 need it.");
        const principals = statements(r.Role.AssumeRolePolicyDocument).filter((s) => s.Effect === "Allow")
          .flatMap((s) => (typeof s.Principal === "string" ? [s.Principal] : Object.values(s.Principal || {}).flat()));
        const others = principals.filter((p) => p !== "ec2.amazonaws.com");
        if (others.length) return fail(`${ROLE} also trusts ${others.join(", ")}.`, PAGE.roles, "Trust relationships > Edit: keep only the service ec2.amazonaws.com.");
        return principals.length
          ? pass("ec2.amazonaws.com")
          : fail(`${ROLE} trusts nobody, so no server can use it.`, PAGE.roles, "Trust relationships > Edit: allow ec2.amazonaws.com to call sts:AssumeRole.");
      },
    },
    {
      id: "s03.role.policy",
      title: "It has AmazonSSMManagedInstanceCore, and no administrator policy",
      run: async (ctx) => {
        if (!(await role(ctx))) return skip(`needs ${ROLE}`);
        const attached = (await ctx.aws(["iam", "list-attached-role-policies", "--role-name", ROLE])).AttachedPolicies || [];
        const wide = attached.map((p) => p.PolicyArn).filter((arn) => /\/(AdministratorAccess|PowerUserAccess|IAMFullAccess)$/.test(arn)).map((arn) => arn.split("/").pop());
        if (wide.length) return fail(`${ROLE} has ${wide.join(", ")}: anyone on a server would get it too.`, PAGE.roles, "Permissions tab: remove it.");
        return attached.some((p) => p.PolicyArn === SSM_POLICY)
          ? pass("attached")
          : fail(`${ROLE} does not have AmazonSSMManagedInstanceCore.`, PAGE.lab, "Permissions > Add permissions > Attach policies. Without it Session Manager cannot reach the server.");
      },
    },
    {
      id: "s03.role.tag",
      title: "The role is tagged Project=ThendralTasks",
      run: async (ctx) => {
        const r = await role(ctx);
        if (!r) return skip(`needs ${ROLE}`);
        const value = tag(r.Role, "Project");
        return value === "ThendralTasks" ? pass("Project=ThendralTasks") : fail(`Project is "${value ?? "missing"}", expected ThendralTasks.`, PAGE.lab, "Tags tab > Manage tags.");
      },
    },
  ];
}
