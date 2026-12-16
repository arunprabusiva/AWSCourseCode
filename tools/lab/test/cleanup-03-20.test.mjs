// Tests for lab cleanup and lab leftovers on stages 3, 15 and 20. AWS is faked; nothing is deleted anywhere.
import { test } from "node:test";
import assert from "node:assert/strict";

import { main } from "../cli.mjs";
import { useLabSandbox, fake, calls, tcp } from "./harness.mjs";

const box = useLabSandbox();
process.env.LAB_POLL_MS = "0";
const changes = () => calls().map((c) => `${c[0]} ${c[1]}`).filter((o) => !/ (get|list|describe|head)-/.test(o));
const policy = (name) => ({ PolicyName: name, PolicyArn: `arn:aws:iam::aws:policy/${name}` });
const gone = { error: "nope", code: "NoSuchEntity" };

// ---- stage 3 ----------------------------------------------------------------

const PROFILE = { InstanceProfileName: "tt-ec2-ssm-role", Arn: "arn:aws:iam::111122223333:instance-profile/tt-ec2-ssm-role" };
const stage3 = ({ members = [], instances = [], password = true } = {}) => [
  { match: ["iam", "get-user"], response: { User: {} } },
  { match: ["iam", "delete-login-profile"], ...(password ? { text: "" } : gone) },
  { match: ["iam", "list-access-keys"], response: { AccessKeyMetadata: [{ AccessKeyId: "AKIAEXAMPLE" }] } },
  { match: ["iam", "list-mfa-devices"], response: { MFADevices: [{ SerialNumber: "arn:aws:iam::111122223333:mfa/karthik" }] } },
  { match: ["iam", "list-groups-for-user"], response: { Groups: [{ GroupName: "tt-readonly" }] } },
  { match: ["iam", "get-group"], response: { Users: members.map((UserName) => ({ UserName })) } },
  { match: ["iam", "list-attached-group-policies"], response: { AttachedPolicies: [policy("ReadOnlyAccess")] } },
  { match: ["iam", "get-role"], response: { Role: {} } },
  { match: ["iam", "list-instance-profiles-for-role"], response: { InstanceProfiles: [PROFILE] } },
  { match: ["iam", "list-attached-role-policies"], response: { AttachedPolicies: [policy("AmazonSSMManagedInstanceCore")] } },
  { match: ["ec2", "describe-instances"], response: { Reservations: [{ Instances: instances.map((InstanceId) => ({ InstanceId })) }] } },
  { match: ["iam"], text: "" },
];

test("cleanup 3: the user with all it has, then the group, then the role and its instance profile", async () => {
  fake(stage3());
  assert.equal(await main(["cleanup", "3", "--yes"]), 0, box.printed);
  assert.deepEqual(changes(), [
    "iam delete-login-profile", "iam delete-access-key", "iam deactivate-mfa-device", "iam delete-virtual-mfa-device", "iam remove-user-from-group", "iam delete-user",
    "iam detach-group-policy", "iam delete-group",
    "iam remove-role-from-instance-profile", "iam delete-instance-profile", "iam detach-role-policy", "iam delete-role",
  ]);
  const touched = calls().filter((c) => /^(delete|remove|detach|deactivate)/.test(c[1])).flat();
  assert.ok(!touched.includes("tt-admins"), "the admin group is never touched");
});

test("cleanup 3 keeps a role that a server uses and a group with other members, and copes with no password", async () => {
  fake(stage3({ members: ["priya"], instances: ["i-web"], password: false }));
  assert.equal(await main(["cleanup", "3", "--yes"]), 1);
  assert.ok(changes().includes("iam delete-user"));
  assert.ok(!changes().some((o) => /delete-group|role|instance-profile/.test(o)), changes().join(", "));
  assert.match(box.printed, /still used by i-web/);
  assert.match(box.printed, /still has members \(priya\)/);
});

// ---- stage 15 ---------------------------------------------------------------

const nfsFrom = (id) => tcp(2049, id);
const efsSg = { GroupId: "sg-efs", GroupName: "efs-sg-1", VpcId: "vpc-d", IpPermissions: [nfsFrom("sg-inst")] };
const stage15 = ({ keys = ["notes.txt"], more, client = "instance-sg-1" } = {}) => [
  { match: ["ec2", "describe-instances"], response: { Reservations: [{ Instances: [{ InstanceId: "i-1" }, { InstanceId: "i-2" }] }] } },
  { match: ["efs", "describe-file-systems"], response: { FileSystems: [{ Name: "storage-lab-efs", FileSystemId: "fs-1" }, { Name: "payroll", FileSystemId: "fs-9" }] } },
  { match: ["efs", "describe-mount-targets"], times: 2, response: { MountTargets: [{ MountTargetId: "mt-a" }, { MountTargetId: "mt-b" }] } },
  { match: ["efs", "describe-mount-targets"], response: { MountTargets: [] } },
  { match: ["efs", "describe-mount-target-security-groups"], response: { SecurityGroups: ["sg-efs"] } },
  { match: ["ec2", "describe-security-groups"], contains: "--group-ids sg-efs", response: { SecurityGroups: [efsSg] } },
  { match: ["ec2", "describe-security-groups"], contains: "--group-ids sg-inst", response: { SecurityGroups: [{ GroupId: "sg-inst", GroupName: client }] } },
  { match: ["ec2", "describe-security-groups"], contains: "vpc-id,Values=vpc-d", response: { SecurityGroups: [efsSg, { GroupId: "sg-inst", GroupName: client }] } },
  { match: ["s3api", "list-buckets"], response: { Buckets: [{ Name: "payroll" }, { Name: "meera-storage-lab-48213" }] } },
  { match: ["s3api", "list-object-versions"], times: 2, response: { Versions: keys.map((Key) => ({ Key, VersionId: "v1" })), DeleteMarkers: [], ...(more ? { NextToken: "t" } : {}) } },
  { match: ["s3api", "list-object-versions"], response: {} },
  { match: ["s3api"], text: "" },
  { match: ["efs"], text: "" },
  { match: ["ec2"], text: "" },
];

test("cleanup 15: servers, mount targets, file system, the wizard's two groups, then the bucket; nothing else", async () => {
  fake(stage15());
  assert.equal(await main(["cleanup", "15", "--yes"]), 0, box.printed);
  assert.deepEqual(changes(), [
    "ec2 terminate-instances", "ec2 wait",
    "efs delete-mount-target", "efs delete-mount-target", "efs delete-file-system",
    "ec2 revoke-security-group-ingress", "ec2 delete-security-group", "ec2 delete-security-group",
    "s3api delete-objects", "s3api delete-bucket",
  ]);
  const deletedGroups = calls().filter((c) => c[1] === "delete-security-group").map((c) => c[3]);
  assert.deepEqual(deletedGroups, ["sg-inst", "sg-efs"]);
  assert.ok(!calls().some((c) => c.includes("payroll") || c.includes("fs-9")), "other buckets and file systems are not touched");
});

test("cleanup 15 does not empty a bucket that holds other files, or more than one page of versions", async () => {
  for (const options of [{ keys: ["notes.txt", "invoices/2026.pdf"] }, { more: true }]) {
    fake(stage15(options));
    assert.equal(await main(["cleanup", "15", "--yes"]), 1);
  }
  assert.ok(!changes().some((o) => o.startsWith("s3api")), changes().join(", "));
  assert.match(box.printed, /holds more than the lab's files \(invoices\/2026\.pdf\)/);
});

test("cleanup 15 leaves a security group the learner named, and says so", async () => {
  fake([{ match: ["ec2", "delete-security-group"], contains: "sg-efs", error: "in use", code: "DependencyViolation" }, ...stage15({ client: "my-own-sg" })]);
  assert.equal(await main(["cleanup", "15", "--yes"]), 1);
  assert.ok(!calls().some((c) => c[1] === "delete-security-group" && c.includes("sg-inst")));
  assert.match(box.printed, /efs-sg-1 \(sg-efs\)/);
});

// ---- stage 20 ---------------------------------------------------------------

test("cleanup 20 deletes tt-test-network and no other stack", async () => {
  fake([
    { match: ["cloudformation", "list-stacks"], response: { StackSummaries: [{ StackName: "tt-checkpoint" }, { StackName: "tt-test-network" }, { StackName: "billing" }] } },
    { match: ["cloudformation"], text: "" },
  ]);
  assert.equal(await main(["cleanup", "20", "--yes"]), 0, box.printed);
  assert.deepEqual(changes(), ["cloudformation delete-stack", "cloudformation wait"]);
  assert.ok(calls().filter((c) => c[1] !== "list-stacks").every((c) => c.includes("tt-test-network")));
});

test("cleanup 2, 9, 12 and 24 delete nothing: the budget stays, and the rest is not in AWS", async () => {
  fake([]);
  for (const n of ["2", "9", "12", "24"]) assert.equal(await main(["cleanup", n, "--yes"]), 0, box.printed);
  assert.equal(box.printed.match(/created nothing that needs cleaning up/g).length, 4);
});
