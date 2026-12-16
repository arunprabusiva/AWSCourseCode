// Tests for the stage 2, 3, 9, 12, 15, 20 and 24 checks, and for `lab report all` over the real labs folder.
// AWS, kubectl and GitHub are faked; nothing leaves this machine.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { main } from "../cli.mjs";
import { loadConfig, listStages, findStage } from "../state.mjs";
import { parseRepo } from "../checks/github.mjs";
import { useLabSandbox, fake, http, results, calls, tcp } from "./harness.mjs";

const box = useLabSandbox();
beforeEach(() => {
  process.env.LAB_GIT_ORIGIN = "https://github.com/arunprabusiva/AWSCourseCode.git";
  process.env.LAB_KUBECTL_BIN = process.env.LAB_AWS_BIN; // the same fake answers for kubectl
});
const useFork = (github = "meera/AWSCourseCode") => {
  const file = path.join(process.env.LAB_HOME, "config.json");
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), github }));
};
const readOnly = () => assert.ok(
  calls().every((c) => /^(get|list|describe|simulate)/.test(c[1]) || c[0] === "get"),
  `verify must only read: ${calls().map((c) => c.slice(0, 2).join(" ")).join(", ")}`
);
const statuses = (n, status) => Object.values(results(n)).filter((r) => r.status === status).map((r) => r.id);

// ---- stage 2 ----------------------------------------------------------------

function stage2({ mfa = 1, keys = 0, budgets, types = ["FORECASTED", "ACTUAL"], people = 2 } = {}) {
  return [
    { match: ["iam", "get-account-summary"], response: { SummaryMap: { AccountMFAEnabled: mfa, AccountAccessKeysPresent: keys } } },
    { match: ["budgets", "describe-budgets"], response: { Budgets: budgets ?? [{ BudgetName: "tt-monthly", BudgetType: "COST", TimeUnit: "MONTHLY", BudgetLimit: { Amount: "12.0", Unit: "USD" } }] } },
    { match: ["budgets", "describe-notifications-for-budget"], response: { Notifications: types.map((NotificationType) => ({ NotificationType, ComparisonOperator: "GREATER_THAN", Threshold: 80, ThresholdType: "PERCENTAGE" })) } },
    { match: ["budgets", "describe-subscribers-for-notification"], response: { Subscribers: Array(people).fill({ SubscriptionType: "EMAIL", Address: "x@example.com" }) } },
  ];
}

test("stage 2: a locked root user and a budget with two alerts pass", async () => {
  fake(stage2());
  assert.equal(await main(["verify", "2"]), 0, box.printed);
  assert.equal(statuses("02", "PASS").length, 5);
  assert.ok(!box.printed.includes("x@example.com"), "recipients' addresses are not printed");
  readOnly();
});

test("stage 2: no MFA, a root key and a missing forecast alert fail; another name and one recipient warn", async () => {
  fake(stage2({ mfa: 0, keys: 1, types: ["ACTUAL"], people: 1, budgets: [{ BudgetName: "mine", BudgetType: "COST", TimeUnit: "MONTHLY" }] }));
  assert.equal(await main(["verify", "2"]), 1);
  const r = results("02");
  assert.deepEqual(statuses("02", "FAIL"), ["s02.root.mfa", "s02.root.no-keys", "s02.budget.alerts"]);
  assert.match(r["s02.budget.alerts"].detail, /forecast/);
  assert.deepEqual(statuses("02", "WARN"), ["s02.budget.found", "s02.budget.recipients"]);
});

test("stage 2: no budget fails once and skips the rest", async () => {
  fake(stage2({ budgets: [] }));
  assert.equal(await main(["verify", "2"]), 1);
  assert.deepEqual(statuses("02", "FAIL"), ["s02.budget.found"]);
  assert.equal(statuses("02", "SKIP").length, 2);
});

// ---- stage 3 ----------------------------------------------------------------

const none = { error: "nope", code: "NoSuchEntity" };
const policy = (name) => ({ PolicyName: name, PolicyArn: `arn:aws:iam::aws:policy/${name}` });
function stage3({ arn = "arn:aws:iam::111122223333:user/meera", mfa = [{}], group = [policy("ReadOnlyAccess")], members = ["karthik-demo"], user = true, terminate = "implicitDeny", trust = { Service: "ec2.amazonaws.com" }, role = [policy("AmazonSSMManagedInstanceCore")] } = {}) {
  return [
    { match: ["sts", "get-caller-identity"], response: { Arn: arn } },
    { match: ["iam", "list-mfa-devices"], response: { MFADevices: mfa } },
    { match: ["iam", "get-group"], response: { Users: members.map((UserName) => ({ UserName })) } },
    { match: ["iam", "list-attached-group-policies"], response: { AttachedPolicies: group } },
    { match: ["iam", "get-user"], ...(user ? { response: { User: { Arn: "arn:aws:iam::111122223333:user/karthik-demo" } } } : none) },
    { match: ["iam", "simulate-principal-policy"], response: { EvaluationResults: [{ EvalActionName: "ec2:DescribeInstances", EvalDecision: "allowed" }, { EvalActionName: "ec2:TerminateInstances", EvalDecision: terminate }] } },
    { match: ["iam", "get-role"], response: { Role: { AssumeRolePolicyDocument: { Statement: [{ Effect: "Allow", Principal: trust, Action: "sts:AssumeRole" }] }, Tags: [{ Key: "Project", Value: "ThendralTasks" }] } } },
    { match: ["iam", "list-attached-role-policies"], response: { AttachedPolicies: role } },
  ];
}

test("stage 3: the group, the user and the role pass", async () => {
  fake(stage3());
  assert.equal(await main(["verify", "3"]), 0, box.printed);
  assert.equal(statuses("03", "PASS").length, 7);
  readOnly();
});

test("stage 3: no MFA, a wider group, a user who can terminate, and a role for everyone fail", async () => {
  fake(stage3({ mfa: [], group: [policy("ReadOnlyAccess"), policy("AmazonEC2FullAccess")], members: [], terminate: "allowed", trust: { Service: "ec2.amazonaws.com", AWS: "*" }, role: [policy("AdministratorAccess")] }));
  assert.equal(await main(["verify", "3"]), 1);
  const r = results("03");
  assert.equal(statuses("03", "FAIL").length, 6, box.printed);
  assert.match(r["s03.group.read-only"].detail, /AmazonEC2FullAccess/);
  assert.match(r["s03.role.trust"].detail, /also trusts \*/);
  assert.match(r["s03.role.policy"].detail, /AdministratorAccess/);
});

test("stage 3: deleting karthik-demo after the lab is allowed, and a role sign-in needs no IAM MFA", async () => {
  fake(stage3({ user: false, arn: "arn:aws:sts::111122223333:assumed-role/AWSReservedSSO_Admin/meera" }));
  assert.equal(await main(["verify", "3"]), 0, box.printed);
  const r = results("03");
  assert.equal(r["s03.user.member"].status, "WARN");
  assert.equal(r["s03.user.simulated"].status, "SKIP");
  assert.match(r["s03.you.mfa"].detail, /through a role/);
});

// ---- stage 9 ----------------------------------------------------------------

const ok = (body) => ({ ok: true, status: 200, body: typeof body === "string" ? body : JSON.stringify(body) });
const missing = { ok: false, status: 404, body: "{}" };
function fork9(over = {}) {
  const base = "https://api.github.com/repos/meera/AWSCourseCode";
  const pages = {
    "": ok({ full_name: "meera/AWSCourseCode", fork: true, source: { full_name: "arunprabusiva/AWSCourseCode" } }),
    "/git/trees/main?recursive=1": ok({ tree: [{ path: "app/api/server.js" }, { path: ".env.example" }] }),
    "/rules/branches/main": ok([{ type: "deletion" }, { type: "pull_request" }]),
    "/branches/main": ok({ protected: false }),
    "/pulls?state=closed&base=main&per_page=100": ok([{ title: "Add changelog", merged_at: "2026-12-10T10:00:00Z" }]),
    "/git/ref/tags/v1.0.0": ok({ object: { type: "tag" } }),
    "/compare/v1.0.0...main": ok({ status: "ahead" }),
    "/releases/tags/v1.0.0": ok({ tag_name: "v1.0.0" }),
    ...over,
  };
  http(Object.fromEntries(Object.entries(pages).map(([p, v]) => [base + p, v])));
}

test("stage 9: a protected fork with release v1.0.0 passes, without any AWS call", async () => {
  useFork();
  fork9();
  fake([]);
  assert.equal(await main(["verify", "9"]), 0, box.printed);
  assert.equal(statuses("09", "PASS").length, 6);
  assert.ok(!fs.existsSync(process.env.LAB_FAKE_AWS_LOG), "no AWS calls");
});

test("stage 9: the fork comes from the clone's origin when init was not told", async () => {
  process.env.LAB_GIT_ORIGIN = "git@github.com:meera/AWSCourseCode.git";
  fork9();
  assert.equal(await main(["verify", "9"]), 0, box.printed);
});

test("stage 9: each missing step is named", async () => {
  useFork();
  fork9({
    "": ok({ full_name: "meera/AWSCourseCode", fork: false }),
    "/git/trees/main?recursive=1": ok({ tree: [{ path: ".env" }, { path: "app/api/node_modules/pg/index.js" }] }),
    "/rules/branches/main": ok([]),
    "/pulls?state=closed&base=main&per_page=100": ok([{ merged_at: null }]),
    "/compare/v1.0.0...main": ok({ status: "diverged" }),
    "/releases/tags/v1.0.0": missing,
  });
  assert.equal(await main(["verify", "9"]), 1);
  assert.equal(statuses("09", "FAIL").length, 6, box.printed);
  assert.match(results("09")["s09.main.clean"].detail, /\.env, app\/api\/node_modules/);
});

test("stage 9: classic protection counts, and a lightweight tag only warns", async () => {
  useFork();
  fork9({ "/rules/branches/main": ok([]), "/branches/main": ok({ protected: true }), "/git/ref/tags/v1.0.0": ok({ object: { type: "commit" } }) });
  assert.equal(await main(["verify", "9"]), 0, box.printed);
  assert.deepEqual(statuses("09", "WARN"), ["s09.tag.on-main"]);
});

test("stage 9: the course repository is not your fork, and GitHub's limit is never a pass", async () => {
  fork9();
  assert.equal(await main(["verify", "9"]), 1);
  assert.match(results("09")["s09.fork.found"].hint, /lab init --github/);
  assert.equal(statuses("09", "SKIP").length, 5);
  useFork();
  fork9({ "": { ok: false, status: 403, body: "{}" } });
  assert.equal(await main(["verify", "9"]), 1);
  assert.match(results("09")["s09.fork.found"].detail, /too many requests/);
});

test("init --github keeps your fork, and refuses the course repository", async () => {
  fake([{ match: ["sts", "get-caller-identity"], response: { Account: "111122223333", Arn: "arn:aws:iam::111122223333:user/meera" } }]);
  assert.equal(await main(["init", "--github", "meera"]), 0, box.printed);
  assert.equal(loadConfig().github, "meera/AWSCourseCode");
  assert.equal(await main(["init"]), 0);
  assert.equal(loadConfig().github, "meera/AWSCourseCode", "kept by a later init");
  assert.equal(await main(["init", "--github", "arunprabusiva"]), 2);
  assert.equal(await main(["init", "--github", "https://evil.example/x?y"]), 2);
});

test("parseRepo reads names and GitHub URLs, and nothing else", () => {
  for (const t of ["meera", "meera/AWSCourseCode", "https://github.com/meera/AWSCourseCode.git", "git@github.com:meera/AWSCourseCode.git", "https://github.com/meera/AWSCourseCode/"]) assert.equal(parseRepo(t), "meera/AWSCourseCode", t);
  for (const t of ["", "https://gitlab.com/meera/x", "a/b/c", "meera/x?y=1"]) assert.equal(parseRepo(t), null, t);
});

// ---- stage 12 ---------------------------------------------------------------

const WEB_YML = "https://raw.githubusercontent.com/meera/AWSCourseCode/main/config/web.yml";
function stage12({ limits = ["10m", "10m"], ran = true, sg = [tcp(80)] } = {}) {
  return [
    { match: ["ssm", "list-commands"], response: { Commands: [
      { CommandId: "c-new", RequestedDateTime: "2026-12-12T10:00:00Z", Parameters: { commands: ["uptime"] } },
      ...(ran ? [
        { CommandId: "c-old", RequestedDateTime: "2026-12-10T10:00:00Z", Parameters: { commands: ["grep -h client_max_body_size /etc/nginx/conf.d/*.conf"] } },
        { CommandId: "c-grep", RequestedDateTime: "2026-12-11T10:00:00Z", Parameters: { commands: ["hostname; grep -h client_max_body_size /etc/nginx/conf.d/*.conf"] } },
      ] : []),
    ] } },
    { match: ["ssm", "list-command-invocations"], contains: "c-grep", response: { CommandInvocations: limits.map((l, i) => ({ InstanceId: `i-${i}`, CommandPlugins: [{ Output: l ? `ip-10-0-0-${i}\n    client_max_body_size ${l};\n` : "" }] })) } },
    { match: ["ec2", "describe-vpcs"], response: { Vpcs: [{ VpcId: "vpc-1" }] } },
    { match: ["ec2", "describe-security-groups"], response: { SecurityGroups: [{ GroupId: "sg-web", IpPermissions: sg }] } },
  ];
}

test("stage 12: one limit on every web server and 20m merged pass; a server without Nginx is ignored", async () => {
  useFork();
  http({ [WEB_YML]: ok("  vars:\n    upload_limit: 20m\n    api_address: 127.0.0.1:3000\n") });
  fake(stage12({ limits: ["10m", "10m", ""] }));
  assert.equal(await main(["verify", "12"]), 0, box.printed);
  assert.match(results("12")["s12.fleet.asked"].detail, /2 of 3/);
  readOnly();
});

test("stage 12: leftover drift, an unmerged limit and open SSH fail", async () => {
  useFork();
  http({ [WEB_YML]: ok("    upload_limit: 10m\n") });
  fake(stage12({ limits: ["10m", "1m"], sg: [tcp(80), tcp(22)] }));
  assert.equal(await main(["verify", "12"]), 1);
  assert.deepEqual(statuses("12", "FAIL"), ["s12.fleet.same-limit", "s12.fork.limit", "s12.sg.no-ssh"]);
  assert.match(results("12")["s12.fleet.same-limit"].detail, /i-1 has 1m/);
});

test("stage 12: servers that disagree fail, and so does never asking", async () => {
  useFork();
  http({ [WEB_YML]: ok("    upload_limit: 20m\n") });
  fake(stage12({ limits: ["10m", "20m"] }));
  assert.equal(await main(["verify", "12"]), 1);
  assert.match(results("12")["s12.fleet.same-limit"].detail, /disagree/);
  fake(stage12({ ran: false }));
  assert.equal(await main(["verify", "12"]), 1);
  assert.equal(results("12")["s12.fleet.asked"].status, "FAIL");
  assert.equal(results("12")["s12.fleet.same-limit"].status, "SKIP");
});

// ---- stage 15 ---------------------------------------------------------------

const BUCKET = "meera-storage-lab-48213";
const allOn = { BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: true };
function stage15({ buckets = ["other", BUCKET], block = allOn, versioning = { Status: "Enabled" }, versions = 2, hidden = false, days = 30, fs: files = [{ Name: "storage-lab-efs", FileSystemId: "fs-1", LifeCycleState: "available" }], zones = ["a", "b"], nfs = tcp(2049, "sg-inst"), count = 2, ssh = [] } = {}) {
  return [
    { match: ["s3api", "list-buckets"], response: { Buckets: buckets.map((Name) => ({ Name })) } },
    { match: ["s3api", "get-public-access-block"], ...(block ? { response: { PublicAccessBlockConfiguration: block } } : { error: "none", code: "NoSuchPublicAccessBlockConfiguration" }) },
    { match: ["s3api", "get-bucket-versioning"], response: versioning },
    { match: ["s3api", "list-object-versions"], response: { Versions: Array.from({ length: versions }, (_, i) => ({ Key: "notes.txt", VersionId: `v${i}` })), DeleteMarkers: hidden ? [{ Key: "notes.txt", IsLatest: true }] : [] } },
    { match: ["s3api", "get-bucket-lifecycle-configuration"], ...(days ? { response: { Rules: [{ ID: "tidy-old-versions", Status: "Enabled", NoncurrentVersionExpiration: { NoncurrentDays: days } }] } } : { error: "none", code: "NoSuchLifecycleConfiguration" }) },
    { match: ["efs", "describe-file-systems"], response: { FileSystems: files } },
    { match: ["efs", "describe-mount-targets"], response: { MountTargets: zones.map((z) => ({ MountTargetId: `mt-${z}`, LifeCycleState: "available", AvailabilityZoneName: `eu-west-1${z}` })) } },
    { match: ["efs", "describe-mount-target-security-groups"], response: { SecurityGroups: ["sg-efs"] } },
    { match: ["ec2", "describe-instances"], response: { Reservations: [{ Instances: Array.from({ length: count }, (_, i) => ({ InstanceId: `i-${i}`, State: { Name: "running" }, IamInstanceProfile: { Arn: "arn:aws:iam::111122223333:instance-profile/tt-ec2-ssm-role" }, SecurityGroups: [{ GroupId: "sg-inst" }] })) }] } },
    { match: ["ec2", "describe-security-groups"], contains: "sg-efs", response: { SecurityGroups: [{ GroupId: "sg-efs", GroupName: "efs-sg-1", IpPermissions: [nfs] }] } },
    { match: ["ec2", "describe-security-groups"], contains: "sg-inst", response: { SecurityGroups: [{ GroupId: "sg-inst", GroupName: "instance-sg-1", IpPermissions: ssh }] } },
  ];
}

test("stage 15: the bucket and the shared folder pass", async () => {
  fake(stage15());
  assert.equal(await main(["verify", "15"]), 0, box.printed);
  assert.equal(statuses("15", "PASS").length, 10);
  readOnly();
});

test("stage 15: a public, unversioned bucket, a hidden file, one zone, NFS for everyone and SSH fail", async () => {
  fake(stage15({ block: null, versioning: {}, hidden: true, days: 0, zones: ["a"], nfs: tcp(2049), count: 1, ssh: [tcp(22)] }));
  assert.equal(await main(["verify", "15"]), 1);
  assert.equal(statuses("15", "FAIL").length, 8, box.printed);
  assert.match(results("15")["s15.object.recovered"].detail, /delete marker/);
  assert.match(results("15")["s15.efs.nfs-scoped"].detail, /whole internet/);
});

test("stage 15: a mount that would hang is explained", async () => {
  fake(stage15({ nfs: tcp(2049, "sg-someone-else") }));
  assert.equal(await main(["verify", "15"]), 1);
  assert.deepEqual(statuses("15", "FAIL"), ["s15.efs.nfs-scoped"]);
});

test("stage 15: after the clean-up nothing can be checked, and that is not a pass", async () => {
  fake(stage15({ buckets: [], fs: [], count: 0 }));
  assert.equal(await main(["verify", "15"]), 1);
  assert.deepEqual(statuses("15", "FAIL"), ["s15.bucket.found", "s15.efs.found", "s15.servers.two"]);
  assert.match(results("15")["s15.bucket.found"].hint, /verify first, clean up after/);
});

// ---- stage 20 ---------------------------------------------------------------

function stage20({ stack = {}, deleted = ["tt-test-network"], changeSets = [], publicIp = true, privateOpen = false } = {}) {
  const net = (name, az, MapPublicIpOnLaunch = false) => ({ SubnetId: `subnet-${name}`, AvailabilityZone: az, MapPublicIpOnLaunch, Tags: [{ Key: "Name", Value: `tt-test-${name}` }] });
  const out = { DestinationCidrBlock: "0.0.0.0/0", GatewayId: "igw-1" };
  return [
    { match: ["cloudformation", "describe-stacks"], ...(stack ? { response: { Stacks: [{ StackStatus: "CREATE_COMPLETE", Parameters: [{ ParameterKey: "EnvName", ParameterValue: "test" }, { ParameterKey: "VpcCidr", ParameterValue: "10.30.0.0/16" }], Outputs: [{ OutputKey: "VpcId", OutputValue: "vpc-t" }], DriftInformation: { StackDriftStatus: "NOT_CHECKED" }, ...stack }] } } : { error: "Stack with id tt-test-network does not exist", code: "ValidationError" }) },
    { match: ["cloudformation", "list-stacks"], response: { StackSummaries: deleted.map((StackName) => ({ StackName, StackStatus: "DELETE_COMPLETE" })) } },
    { match: ["cloudformation", "list-change-sets"], response: { Summaries: changeSets.map((ChangeSetName) => ({ ChangeSetName })) } },
    { match: ["ec2", "describe-subnets"], response: { Subnets: [net("public-a", "a", publicIp), net("public-b", "b", true), net("private-a", "a"), net("private-b", "b")] } },
    { match: ["ec2", "describe-route-tables"], response: { RouteTables: [
      { Routes: [out], Associations: [{ SubnetId: "subnet-public-a" }, { SubnetId: "subnet-public-b" }] },
      { Routes: privateOpen ? [out] : [], Associations: [{ SubnetId: "subnet-private-a" }, { SubnetId: "subnet-private-b" }] },
    ] } },
  ];
}

test("stage 20: a rebuilt stack that matches its template passes", async () => {
  fake(stage20());
  assert.equal(await main(["verify", "20"]), 0, box.printed);
  assert.equal(statuses("20", "PASS").length, 6);
  readOnly();
  assert.ok(!calls().some((c) => c[1] === "detect-stack-drift"));
});

test("stage 20: the executed range change, no rebuild and drift fail; a leftover change set warns", async () => {
  fake(stage20({
    stack: { Parameters: [{ ParameterKey: "EnvName", ParameterValue: "test" }, { ParameterKey: "VpcCidr", ParameterValue: "10.31.0.0/16" }], DriftInformation: { StackDriftStatus: "DRIFTED" } },
    deleted: ["another-stack"], changeSets: ["new-range"], publicIp: false, privateOpen: true,
  }));
  assert.equal(await main(["verify", "20"]), 1);
  assert.deepEqual(statuses("20", "FAIL"), ["s20.stack.parameters", "s20.stack.rebuilt", "s20.stack.no-drift", "s20.network.shape"]);
  assert.deepEqual(statuses("20", "WARN"), ["s20.changesets.none"]);
  assert.match(results("20")["s20.network.shape"].detail, /tt-test-public-a does not assign public.*tt-test-private-a has a route/);
});

test("stage 20: without the stack it says when to verify", async () => {
  fake(stage20({ stack: null }));
  assert.equal(await main(["verify", "20"]), 1);
  assert.match(results("20")["s20.stack.complete"].hint, /before the final delete-stack/);
});

// ---- stage 24 ---------------------------------------------------------------

const API_YAML = "https://raw.githubusercontent.com/meera/AWSCourseCode/main/k8s/api.yaml";
function stage24({ image = "tt-api:v2", revision = "4", replicas = 3, status = { replicas: 3, updatedReplicas: 3, readyReplicas: 3 }, maxUnavailable = 0, envFrom, claim = "Bound" } = {}) {
  return [
    { match: ["get", "nodes"], response: { items: [{ status: { conditions: [{ type: "Ready", status: "True" }] } }] } },
    { match: ["get", "deployment", "tt-postgres"], response: { status: { readyReplicas: 1 } } },
    { match: ["get", "persistentvolumeclaim", "tt-postgres-data"], response: { status: { phase: claim } } },
    { match: ["get", "deployment", "tt-api"], response: {
      metadata: { annotations: { "deployment.kubernetes.io/revision": revision } },
      spec: { replicas, strategy: { rollingUpdate: { maxUnavailable } }, template: { spec: { containers: [{ name: "api", image, readinessProbe: {}, envFrom: envFrom ?? [{ configMapRef: { name: "tt-api-config" } }, { secretRef: { name: "tt-db" } }] }] } } },
      status,
    } },
  ];
}

test("stage 24: three pods on v2 after an undone release pass, with kubectl get on kind-tt only", async () => {
  useFork();
  http({ [API_YAML]: ok("spec:\n  replicas: 3\n") });
  fake(stage24());
  assert.equal(await main(["verify", "24"]), 0, box.printed);
  assert.equal(statuses("24", "PASS").length, 7);
  for (const c of calls()) {
    assert.equal(c[0], "get");
    assert.equal(c[c.indexOf("--context") + 1], "kind-tt");
  }
});

test("stage 24: a stuck rollout, an unbound claim, a missing Secret, unsafe rollouts and 2 replicas in Git fail", async () => {
  useFork();
  http({ [API_YAML]: ok("spec:\n  replicas: 2\n") });
  fake(stage24({ image: "tt-api:does-not-exist", status: { replicas: 4, updatedReplicas: 1, readyReplicas: 3 }, maxUnavailable: "25%", envFrom: [{ configMapRef: { name: "tt-api-config" } }], claim: "Pending" }));
  assert.equal(await main(["verify", "24"]), 1);
  assert.equal(statuses("24", "FAIL").length, 6, box.printed);
  assert.match(results("24")["s24.api.settings"].detail, /Secret tt-db/);
});

test("stage 24: v2 without an undone release does not count, and a missing Deployment is explained", async () => {
  useFork();
  http({ [API_YAML]: ok("  replicas: 3\n") });
  fake(stage24({ revision: "2" }));
  assert.equal(await main(["verify", "24"]), 1);
  assert.deepEqual(statuses("24", "FAIL"), ["s24.api.rolled-back"]);
  fake([stage24()[0], { match: ["get"], error: "deployments.apps not found", code: "NotFound" }]);
  assert.equal(await main(["verify", "24"]), 1);
  assert.match(results("24")["s24.api.three-ready"].detail, /No Deployment tt-api/);
});

test("stage 24: without the cluster, one clear failure and the rest skipped", async () => {
  useFork();
  http({ [API_YAML]: ok("  replicas: 3\n") });
  fake([{ match: ["get"], error: 'context "kind-tt" does not exist' }]);
  assert.equal(await main(["verify", "24"]), 1);
  assert.deepEqual(statuses("24", "FAIL"), ["s24.cluster.ready"]);
  assert.match(results("24")["s24.cluster.ready"].hint, /before kind delete cluster/);
  assert.equal(statuses("24", "SKIP").length, 5);
});

// ---- the labs folder and lab report all --------------------------------------

const NO_CHECK = [1, 4]; // they create nothing in AWS (stage 0 is the roadmap)
const EXPECTED = Array.from({ length: 28 }, (_, i) => i + 1).filter((n) => !NO_CHECK.includes(n));

test("every stage except 1 and 4 has a loadable lab, and its number and check ids match its folder", async () => {
  assert.deepEqual(listStages(), EXPECTED);
  for (const n of EXPECTED) {
    const { dir, meta } = findStage(n);
    assert.equal(meta.stage, n);
    assert.equal(path.basename(dir), `${String(n).padStart(2, "0")}-${meta.slug}`);
    const { default: checks } = await import(new URL(`../../../labs/${path.basename(dir)}/verify.mjs`, import.meta.url));
    const ids = checks({ params: {}, config: {}, memo: {} }).map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length, `stage ${n}: duplicate ids`);
    assert.ok(ids.length && ids.every((id) => id.startsWith(`s${String(n).padStart(2, "0")}.`)), `stage ${n}: ${ids.join(" ")}`);
  }
});

test("lab report all includes the new stages: verified ones with details, the others as not checked", async () => {
  fake([...stage2(), ...stage20()]);
  await main(["verify", "2"]);
  await main(["verify", "20"]);
  box.printed = "";
  assert.equal(await main(["report", "all"]), 0);
  const p = box.printed;
  assert.match(p, /2 of 26 stages with a lab check are complete/);
  assert.match(p, /\| 2 \| A safe AWS account \| 5\/5 passed \(complete\)/);
  assert.match(p, /\| 20 \| Infrastructure as code \| 6\/6 passed \(complete\)/);
  for (const n of [3, 9, 12, 15, 24]) assert.match(p, new RegExp(`\\| ${n} \\| [^|]+ \\| not checked \\|`));
  assert.match(p, /## Lab report: stage 20/);
});
