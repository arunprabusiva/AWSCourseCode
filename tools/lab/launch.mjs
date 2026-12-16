// lab launch NN / lab end NN: build a stage's starting point, and take all of it away again.
//
// A stage offers it with labs/NN-slug/launch/launch.json and a CloudFormation template beside it.
// The template builds only what earlier stages left behind (for stage 16: tt-web-1 and tt-db);
// the stage's own resources are still the learner's work. This file decides which parts are
// needed; cli.mjs asks for confirmation and runs the stack.
import fs from "node:fs";
import path from "node:path";
import { findVpc, findSecurityGroup, flattenRules, findInstance, orNull, tag } from "./checks/common.mjs";

const ROLE = "tt-ec2-ssm-role";

export const launchStackName = (n) => `tt-s${String(n).padStart(2, "0")}-lab`;

/** labs/NN-slug/launch/launch.json with the template's full path, or null. */
export function loadLaunch(stage) {
  const dir = path.join(stage.dir, "launch");
  const file = path.join(dir, "launch.json");
  if (!fs.existsSync(file)) return null;
  const launch = JSON.parse(fs.readFileSync(file, "utf8"));
  return { ...launch, file: path.join(dir, launch.template) };
}

/** The stack's status, or null when there is no such stack. */
export async function stackStatus(aws, name) {
  try {
    const out = await aws(["cloudformation", "describe-stacks", "--stack-name", name]);
    return out.Stacks?.[0]?.StackStatus || null;
  } catch (e) {
    if (e.code === "ValidationError" && /does not exist/.test(e.message)) return null;
    throw e;
  }
}

/** Why a stack failed: CloudFormation's first failure, not the cancellations that follow it. */
export async function failureReason(aws, name) {
  try {
    const out = await aws(["cloudformation", "describe-stack-events", "--stack-name", name]);
    const failed = (out.StackEvents || []).filter((e) => /_FAILED$/.test(e.ResourceStatus || "") && !/cancelled/i.test(e.ResourceStatusReason || ""));
    const first = failed.pop(); // events come newest first
    return first ? `${first.LogicalResourceId}: ${first.ResourceStatusReason}` : null;
  } catch {
    return null;
  }
}

/** Servers and databases the starting point would build, that already exist: ["tt-web-1 (running)"]. */
export async function alreadyThere(aws, launch) {
  const found = [];
  for (const name of launch.servers || []) {
    const i = await findInstance(aws, name);
    if (i) found.push({ name, text: `${name} (${i.State?.Name || "exists"})` });
  }
  for (const name of launch.databases || []) {
    const out = await orNull(aws, ["rds", "describe-db-instances", "--db-instance-identifier", name], ["DBInstanceNotFound", "DBInstanceNotFoundFault"]);
    const db = out?.DBInstances?.[0];
    if (db) found.push({ name, text: `${name} (${db.DBInstanceStatus})` });
  }
  return found;
}

/**
 * Template parameters that fit this account: reuse the learner's network and role where they
 * exist. Returns { params, reuses, problem }.
 */
export async function planLaunch(aws) {
  const params = {};
  const reuses = [];
  const vpc = await findVpc(aws);
  if (vpc) {
    const out = await aws(["ec2", "describe-subnets", "--filters", `Name=vpc-id,Values=${vpc.VpcId}`]);
    const subnet = (name) => (out.Subnets || []).find((s) => tag(s, "Name") === name)?.SubnetId;
    const web = await findSecurityGroup(aws, vpc.VpcId, "tt-web-sg");
    const db = await findSecurityGroup(aws, vpc.VpcId, "tt-db-sg");
    const missing = [
      ...["tt-public-a", "tt-public-b", "tt-private-a", "tt-private-b"].filter((name) => !subnet(name)),
      ...(web ? [] : ["tt-web-sg"]),
      ...(db ? [] : ["tt-db-sg"]),
    ];
    if (missing.length) {
      return { problem: `You have tt-vpc, but not ${missing.join(", ")}. Add what is missing (stages 5 and 6), or delete tt-vpc so that the lab can build a complete network: lab cleanup 5` };
    }
    const open = flattenRules(db.IpPermissions).some((r) => r.source === web.GroupId && r.from <= 5432 && 5432 <= r.to);
    Object.assign(params, {
      VpcId: vpc.VpcId,
      PublicSubnetAId: subnet("tt-public-a"),
      PrivateSubnetIds: `${subnet("tt-private-a")},${subnet("tt-private-b")}`,
      WebSecurityGroupId: web.GroupId,
      DbSecurityGroupId: db.GroupId,
      AddDbRule: String(!open),
    });
    reuses.push("your tt-vpc, its subnets, tt-web-sg and tt-db-sg");
  }
  const role = await orNull(aws, ["iam", "get-role", "--role-name", ROLE], ["NoSuchEntity"]);
  const profile = await orNull(aws, ["iam", "get-instance-profile", "--instance-profile-name", ROLE], ["NoSuchEntity"]);
  params.CreateRole = String(!role);
  params.CreateInstanceProfile = String(!profile);
  if (role) reuses.push(`your role ${ROLE}`);
  return { params, reuses };
}
