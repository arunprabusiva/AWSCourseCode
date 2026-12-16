// Unit tests for the lab tool. Run: npm test (from the repository root).
// AWS is replaced by fake-aws.mjs; nothing here calls AWS or the internet.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { main, typoIp, parseArgs, setOutput } from "../cli.mjs";
import { pickVariant, resolveParams } from "../variant.mjs";
import { flattenRules, diffRules, opensToWorld } from "../checks/common.mjs";
import { markdownReport, summaryTable } from "../report.mjs";
import { loadState } from "../state.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const ACCOUNT = "111122223333";
const MY_IP = "203.0.113.7";

let dir;
let printed;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "lab-test-"));
  process.env.LAB_HOME = path.join(dir, ".lab");
  process.env.LAB_AWS_BIN = path.join(here, "fake-aws.mjs");
  process.env.LAB_FAKE_AWS = path.join(dir, "fake.json");
  process.env.LAB_FAKE_AWS_LOG = path.join(dir, "calls.log");
  process.env.LAB_MY_IP = MY_IP;
  process.env.NO_COLOR = "1";
  delete process.env.LAB_VARIANT;
  delete process.env.LAB_FAKE_HTTP;
  printed = "";
  setOutput((chunk) => {
    printed += chunk;
  });
});

afterEach(() => {
  setOutput(null);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ------------------------------------------------------------ fixtures

function fake(rules) {
  fs.writeFileSync(process.env.LAB_FAKE_AWS, JSON.stringify({ rules }));
}

function config(extra = {}) {
  fs.mkdirSync(process.env.LAB_HOME, { recursive: true });
  fs.writeFileSync(
    path.join(process.env.LAB_HOME, "config.json"),
    JSON.stringify({ region: "eu-west-1", profile: null, accountId: ACCOUNT, learner: "Test Learner", cohort: "c1", ...extra })
  );
}

function state(stages, extra = {}) {
  fs.writeFileSync(path.join(process.env.LAB_HOME, "state.json"), JSON.stringify({ stages, ...extra }));
}

const tags = (name, stage = "06") => [
  { Key: "Name", Value: name },
  { Key: "Project", Value: "ThendralTasks" },
  { Key: "Stage", Value: stage },
];
const tcp = (port, sources = {}) => ({
  IpProtocol: "tcp", FromPort: port, ToPort: port,
  IpRanges: (sources.cidrs || []).map((CidrIp) => ({ CidrIp })),
  Ipv6Ranges: [], PrefixListIds: [],
  UserIdGroupPairs: (sources.groups || []).map((GroupId) => ({ GroupId })),
});

function stage6Rules({ web, db, defaultSg } = {}) {
  return [
    { match: ["ec2", "describe-vpcs"], response: { Vpcs: [{ VpcId: "vpc-1", CidrBlock: "10.0.0.0/16", Tags: tags("tt-vpc", "04") }] } },
    { match: ["ec2", "describe-security-groups"], contains: "group-name,Values=tt-web-sg", response: { SecurityGroups: web ? [web] : [] } },
    { match: ["ec2", "describe-security-groups"], contains: "group-name,Values=tt-db-sg", response: { SecurityGroups: db ? [db] : [] } },
    { match: ["ec2", "describe-security-groups"], contains: "group-name,Values=default", response: { SecurityGroups: [defaultSg || { GroupId: "sg-def", GroupName: "default", IpPermissions: [] }] } },
    { match: ["ec2", "describe-security-groups"], contains: "tag:Name", response: { SecurityGroups: [] } },
  ];
}

const goodWeb = { GroupId: "sg-web", GroupName: "tt-web-sg", Tags: tags("tt-web-sg"), IpPermissions: [tcp(80, { cidrs: ["0.0.0.0/0"] })] };
const goodDb = { GroupId: "sg-db", GroupName: "tt-db-sg", Tags: tags("tt-db-sg"), IpPermissions: [tcp(5432, { groups: ["sg-web"] })] };
const variantA = { "06": { variant: "A", params: { webInbound: [{ protocol: "tcp", from: 80, to: 80, source: "0.0.0.0/0" }] } } };

function results() {
  return Object.fromEntries(loadState().stages["06"].results.map((r) => [r.id, r]));
}

// ------------------------------------------------------------ pure functions

test("variants are stable per account and spread across accounts", () => {
  const variants = ["A", "B", "C", "D"].map((id) => ({ id, params: {} }));
  const one = pickVariant(variants, { accountId: ACCOUNT, stage: 6, salt: "c1" });
  assert.equal(pickVariant(variants, { accountId: ACCOUNT, stage: 6, salt: "c1" }).id, one.id);
  const seen = new Set();
  for (let i = 0; i < 200; i++) seen.add(pickVariant(variants, { accountId: String(100000000000 + i), stage: 6, salt: "c1" }).id);
  assert.equal(seen.size, 4);
});

test("LAB_VARIANT overrides the choice and is marked", () => {
  process.env.LAB_VARIANT = "c";
  const chosen = pickVariant([{ id: "A" }, { id: "C" }], { accountId: ACCOUNT, stage: 6 });
  assert.equal(chosen.id, "C");
  assert.equal(chosen.override, true);
});

test("placeholders are resolved inside nested parameters", () => {
  const out = resolveParams({ webInbound: [{ source: "<myip>/32" }] }, { myip: MY_IP });
  assert.equal(out.webInbound[0].source, `${MY_IP}/32`);
});

test("typoIp changes the third number", () => {
  assert.equal(typoIp("203.0.113.7"), "203.0.114.7");
  assert.equal(typoIp("10.1.255.9"), "10.1.254.9");
});

test("rules compare as sets, whatever the grouping", () => {
  const actual = flattenRules([{ IpProtocol: "tcp", FromPort: 80, ToPort: 80, IpRanges: [{ CidrIp: "0.0.0.0/0" }, { CidrIp: "10.0.0.0/8" }] }]);
  const { missing, extra } = diffRules(actual, [{ protocol: "tcp", from: 80, to: 80, source: "0.0.0.0/0" }]);
  assert.equal(missing.length, 0);
  assert.equal(extra.length, 1);
  assert.equal(extra[0].source, "10.0.0.0/8");
});

test("all-traffic rules count as open to the world on any port", () => {
  const [rule] = flattenRules([{ IpProtocol: "-1", IpRanges: [{ CidrIp: "0.0.0.0/0" }] }]);
  assert.ok(opensToWorld(rule, 22));
});

test("parseArgs reads values and switches", () => {
  const parsed = parseArgs(["init", "--region", "eu-west-1", "--yes", "--name=Ana"]);
  assert.deepEqual(parsed, { command: "init", args: [], flags: { region: "eu-west-1", yes: true, name: "Ana" } });
});

// ------------------------------------------------------------ commands

test("init refuses the root user", async () => {
  fake([{ match: ["sts", "get-caller-identity"], response: { Account: ACCOUNT, Arn: `arn:aws:iam::${ACCOUNT}:root` } }]);
  const code = await main(["init", "--region", "eu-west-1"]);
  assert.equal(code, 4);
  assert.match(printed, /root user/);
});

test("init records the account and Region", async () => {
  fake([{ match: ["sts", "get-caller-identity"], response: { Account: ACCOUNT, Arn: `arn:aws:sts::${ACCOUNT}:assumed-role/AWSReservedSSO_Admin/ana` } }]);
  assert.equal(await main(["init", "--region", "eu-west-1", "--cohort", "c1"]), 0);
  const saved = JSON.parse(fs.readFileSync(path.join(process.env.LAB_HOME, "config.json"), "utf8"));
  assert.equal(saved.accountId, ACCOUNT);
  assert.equal(saved.cohort, "c1");
});

test("start freezes the variant and resolves your IP", async () => {
  config();
  process.env.LAB_VARIANT = "B";
  fake([]);
  assert.equal(await main(["start", "6"]), 0);
  const entry = loadState().stages["06"];
  assert.equal(entry.variant, "B");
  assert.equal(entry.params.webInbound[0].source, `${MY_IP}/32`);
  assert.match(printed, new RegExp(`${MY_IP.replace(/\./g, "\\.")}/32`));
});

test("verify passes a correct stage 6", async () => {
  config();
  state(variantA);
  fake(stage6Rules({ web: goodWeb, db: goodDb }));
  const code = await main(["verify", "6"]);
  assert.equal(code, 0, printed);
  assert.ok(Object.values(results()).every((r) => r.status === "PASS"));
});

test("verify fails when SSH is open to the world", async () => {
  config();
  state(variantA);
  const web = { ...goodWeb, IpPermissions: [tcp(80, { cidrs: ["0.0.0.0/0"] }), tcp(22, { cidrs: ["0.0.0.0/0"] })] };
  fake(stage6Rules({ web, db: goodDb }));
  assert.equal(await main(["verify", "6"]), 1);
  const r = results();
  assert.equal(r["s06.web-sg.no-ssh-world"].status, "FAIL");
  assert.equal(r["s06.web-sg.inbound"].status, "FAIL");
  assert.equal(r["s06.web-sg.no-ssh-world"].pageKey, "s06-production");
});

test("verify explains when the database allows a CIDR instead of tt-web-sg", async () => {
  config();
  state(variantA);
  const db = { ...goodDb, IpPermissions: [tcp(5432, { cidrs: ["10.0.0.0/16"] })] };
  fake(stage6Rules({ web: goodWeb, db }));
  assert.equal(await main(["verify", "6"]), 1);
  const check = results()["s06.db-sg.source-is-web"];
  assert.equal(check.status, "FAIL");
  assert.match(check.hint, /security group tt-web-sg as the source/);
});

test("verify skips dependent checks when the VPC is missing", async () => {
  config();
  state(variantA);
  fake([{ match: ["ec2", "describe-vpcs"], response: { Vpcs: [] } }]);
  assert.equal(await main(["verify", "6"]), 1);
  const r = results();
  assert.equal(r["s06.vpc.found"].status, "FAIL");
  assert.equal(r["s06.web-sg.inbound"].status, "SKIP");
  assert.match(printed, /lab checkpoint 05/);
});

test("verify needs lab start first on a stage with variants", async () => {
  config();
  fake([]);
  assert.equal(await main(["verify", "6"]), 2);
});

test("report masks the account and can redact your IP", async () => {
  const entry = {
    variant: "B", params: { myIp: MY_IP }, checkedAt: "2026-12-11T10:42:00Z",
    results: [{ id: "s06.web-sg.inbound", status: "PASS", detail: `Inbound: TCP 80 from ${MY_IP}/32` }],
  };
  const text = markdownReport({ stage: 6, title: "Security groups", config: { accountId: ACCOUNT, region: "eu-west-1", cohort: "c1", learner: "Ana" }, entry, toolVersion: "1.0.0", redactIp: true });
  assert.ok(!text.includes(ACCOUNT));
  assert.ok(text.includes("••••••3333"));
  assert.ok(!text.includes(MY_IP));
  assert.match(text, /Report digest: [0-9a-f]{8}/);
});

test("breakfix refuses to run without a budget", async () => {
  config();
  state(variantA);
  fake([{ match: ["budgets", "describe-budgets"], response: { Budgets: [] } }]);
  assert.equal(await main(["breakfix", "6", "--yes"]), 4);
  assert.match(printed, /No AWS Budget/);
});

test("breakfix deploys the variant's first incident with your IP", async () => {
  config();
  state(variantA);
  fake([
    { match: ["budgets", "describe-budgets"], response: { Budgets: [{ BudgetName: "monthly" }] } },
    { match: ["cloudformation", "list-stacks"], response: { StackSummaries: [] } },
    { match: ["cloudformation", "deploy"], text: "Successfully created/updated stack" },
    { match: ["cloudformation", "describe-stacks"], response: { Stacks: [{ Outputs: [{ OutputKey: "PageUrl", OutputValue: "http://198.51.100.10/" }] }] } },
  ]);
  assert.equal(await main(["breakfix", "6", "--yes"]), 0, printed);
  const calls = fs.readFileSync(process.env.LAB_FAKE_AWS_LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const deploy = calls.find((c) => c[1] === "deploy");
  assert.ok(deploy.some((a) => a.endsWith("wrong-port.yaml")));
  assert.ok(deploy.includes(`MyIpCidr=${MY_IP}/32`));
  assert.ok(deploy.includes("Project=ThendralTasks"));
  assert.equal(loadState().stages["06"].scenario, "wrong-port");
});

const naclEntries = (extra) => [
  { RuleNumber: 100, Protocol: "6", RuleAction: "allow", Egress: false, CidrBlock: `${MY_IP}/32`, PortRange: { From: 80, To: 80 } },
  { RuleNumber: 100, Protocol: "6", RuleAction: "allow", Egress: true, CidrBlock: "0.0.0.0/0", PortRange: { From: 80, To: 80 } },
  { RuleNumber: 32767, Protocol: "-1", RuleAction: "deny", Egress: true, CidrBlock: "0.0.0.0/0" },
  ...extra,
];

function naclIncident(entries, page = { ok: true, status: 200, body: "<h1>Thendral Tasks is up</h1>" }) {
  config();
  state({
    "06": {
      ...variantA["06"], scenario: "nacl-ephemeral",
      breakfixOutputs: { PageUrl: "http://198.51.100.10/", SecurityGroupId: "sg-inc", SubnetId: "subnet-inc", NetworkAclId: "acl-hard", myIp: MY_IP },
    },
  });
  process.env.LAB_FAKE_HTTP = JSON.stringify({ "http://198.51.100.10/": page });
  fake([
    { match: ["ec2", "describe-security-groups"], response: { SecurityGroups: [{ GroupId: "sg-inc", IpPermissions: [tcp(80, { cidrs: [`${MY_IP}/32`] })] }] } },
    { match: ["ec2", "describe-network-acls"], response: { NetworkAcls: [{ NetworkAclId: "acl-hard", Entries: entries }] } },
  ]);
}

test("incident: adding outbound ephemeral ports fixes the NACL scenario", async () => {
  naclIncident(naclEntries([{ RuleNumber: 120, Protocol: "6", RuleAction: "allow", Egress: true, CidrBlock: "0.0.0.0/0", PortRange: { From: 1024, To: 65535 } }]));
  assert.equal(await main(["verify", "6", "--breakfix"]), 0, printed);
  assert.deepEqual(loadState().stages["06"].solvedScenarios, ["nacl-ephemeral"]);
});

test("incident: an allow-all NACL rule is not accepted as a fix", async () => {
  naclIncident(naclEntries([{ RuleNumber: 90, Protocol: "-1", RuleAction: "allow", Egress: true, CidrBlock: "0.0.0.0/0" }]));
  assert.equal(await main(["verify", "6", "--breakfix"]), 1);
  assert.match(printed, /allows all traffic/);
});

test("cleanup --all deletes incidents, then hand-made groups, then the checkpoint", async () => {
  config();
  state(variantA);
  fake([
    { match: ["cloudformation", "list-stacks"], response: { StackSummaries: [{ StackName: "tt-checkpoint", StackStatus: "CREATE_COMPLETE" }, { StackName: "tt-s06-breakfix", StackStatus: "CREATE_COMPLETE" }] } },
    { match: ["cloudformation", "delete-stack"], text: "" },
    { match: ["cloudformation", "wait"], text: "" },
    { match: ["ec2", "describe-instances"], response: { Reservations: [] } },
    { match: ["ec2", "describe-vpcs"], response: { Vpcs: [{ VpcId: "vpc-1" }] } },
    { match: ["ec2", "describe-security-groups"], contains: "tt-db-sg", response: { SecurityGroups: [{ GroupId: "sg-db" }] } },
    { match: ["ec2", "describe-security-groups"], contains: "tt-web-sg", response: { SecurityGroups: [{ GroupId: "sg-web" }] } },
    { match: ["ec2", "delete-security-group"], text: "" },
    { match: ["ec2", "describe-internet-gateways"], response: { InternetGateways: [] } },
    { match: ["ec2", "describe-subnets"], response: { Subnets: [] } },
    { match: ["ec2", "describe-route-tables"], response: { RouteTables: [] } },
    { match: ["ec2", "delete-vpc"], text: "" },
    // Stages 21-27 have nothing left either.
    { match: ["eks", "describe-cluster"], error: "nope", code: "ResourceNotFoundException" },
    { match: ["sts", "get-caller-identity"], response: { Account: "111122223333" } },
    { match: ["s3api", "head-bucket"], error: "Not Found", code: "404" },
    { match: ["deploy", "get-application"], error: "nope", code: "ApplicationDoesNotExistException" },
    { match: ["iam", "get-role"], error: "nope", code: "NoSuchEntity" },
    { match: ["iam", "get-user"], error: "nope", code: "NoSuchEntity" },
    { match: ["iam", "get-group"], error: "nope", code: "NoSuchEntity" },
    { match: ["efs", "describe-file-systems"], response: { FileSystems: [] } },
    { match: ["s3api", "list-buckets"], response: { Buckets: [] } },
    { match: ["ecs", "describe-services"], error: "nope", code: "ClusterNotFoundException" },
    { match: ["ecs", "describe-clusters"], response: { clusters: [] } },
    { match: ["logs", "describe-log-groups"], response: { logGroups: [] } },
    { match: ["ecr", "describe-repositories"], error: "nope", code: "RepositoryNotFoundException" },
    { match: ["cloudfront", "list-distributions"], response: { DistributionList: {} } },
    { match: ["wafv2", "list-web-acls"], response: { WebACLs: [] } },
    // Stages 14-18 have nothing left in this account.
    { match: ["rds", "describe-db-instances"], error: "not found", code: "DBInstanceNotFound" },
    { match: ["elbv2", "describe-load-balancers"], error: "not found", code: "LoadBalancerNotFound" },
    { match: ["elbv2", "describe-target-groups"], error: "not found", code: "TargetGroupNotFound" },
    { match: ["autoscaling", "describe-auto-scaling-groups"], response: { AutoScalingGroups: [] } },
    { match: ["ec2", "describe-launch-templates"], error: "not found", code: "InvalidLaunchTemplateName.NotFoundException" },
    { match: ["ec2", "describe-images"], response: { Images: [] } },
    { match: ["ec2", "describe-security-groups"], response: { SecurityGroups: [] } },
    { match: ["cloudwatch", "describe-alarms"], response: { MetricAlarms: [] } },
    { match: ["cloudwatch", "list-dashboards"], response: { DashboardEntries: [] } },
    { match: ["events", "describe-rule"], error: "not found", code: "ResourceNotFoundException" },
    { match: ["cloudtrail", "describe-trails"], response: { trailList: [] } },
    { match: ["sns", "list-topics"], response: { Topics: [] } },
  ]);
  assert.equal(await main(["cleanup", "--all", "--yes"]), 0, printed);
  const calls = fs.readFileSync(process.env.LAB_FAKE_AWS_LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const order = calls
    .filter((c) => c[1] === "delete-stack" || c[1] === "delete-security-group")
    .map((c) => c[c.indexOf(c[1] === "delete-stack" ? "--stack-name" : "--group-id") + 1]);
  assert.deepEqual(order, ["tt-s06-breakfix", "sg-db", "sg-web", "tt-checkpoint"]);
});

test("AWS sign-in problems give a clear hint and exit code 3", async () => {
  config();
  state(variantA);
  fake([{ match: ["ec2", "describe-vpcs"], code: "ExpiredToken", error: "The security token included in the request is expired" }]);
  assert.equal(await main(["verify", "6"]), 3);
  assert.match(printed, /aws sso login/);
});

// ------------------------------------------------------------ stage 5

const variant5 = { "05": { variant: "B", params: { vpcCidr: "10.20.0.0/16", prefix: "10.20" } } };
const subnet = (name, cidr, az, publicIp = false) => ({ SubnetId: `subnet-${name}`, CidrBlock: cidr, AvailabilityZone: az, MapPublicIpOnLaunch: publicIp, Tags: tags(name, "05") });

function stage5Rules({ cidr = "10.20.0.0/16", privateAz = "eu-west-1b", mainHasInternet = false, igw = true } = {}) {
  const internet = { DestinationCidrBlock: "0.0.0.0/0", GatewayId: "igw-1" };
  const local = { DestinationCidrBlock: cidr, GatewayId: "local" };
  return [
    { match: ["ec2", "describe-vpcs"], response: { Vpcs: [{ VpcId: "vpc-1", CidrBlock: cidr, Tags: tags("tt-vpc", "05") }] } },
    { match: ["ec2", "describe-vpc-attribute"], response: { EnableDnsHostnames: { Value: true } } },
    { match: ["ec2", "describe-subnets"], response: { Subnets: [
      subnet("tt-public-a", "10.20.0.0/24", "eu-west-1a", true), subnet("tt-public-b", "10.20.1.0/24", "eu-west-1b", true),
      subnet("tt-private-a", "10.20.2.0/24", "eu-west-1a"), subnet("tt-private-b", "10.20.3.0/24", privateAz),
    ] } },
    { match: ["ec2", "describe-internet-gateways"], response: { InternetGateways: igw ? [{ InternetGatewayId: "igw-1", Tags: tags("tt-igw", "05") }] : [] } },
    { match: ["ec2", "describe-route-tables"], response: { RouteTables: [
      { RouteTableId: "rtb-main", Associations: [{ Main: true }], Routes: mainHasInternet ? [local, internet] : [local] },
      { RouteTableId: "rtb-pub", Associations: [{ SubnetId: "subnet-tt-public-a" }, { SubnetId: "subnet-tt-public-b" }], Routes: igw ? [local, internet] : [local] },
    ] } },
  ];
}
const results5 = () => Object.fromEntries(loadState().stages["05"].results.map((r) => [r.id, r]));

test("stage 5: verify passes a correct network", async () => {
  config();
  state(variant5);
  fake(stage5Rules());
  assert.equal(await main(["verify", "5"]), 0, printed);
  assert.ok(Object.values(results5()).every((r) => r.status === "PASS"), printed);
});

test("stage 5: a range that is not on the card fails", async () => {
  config();
  state(variant5);
  fake(stage5Rules({ cidr: "10.0.0.0/16" }));
  assert.equal(await main(["verify", "5"]), 1);
  assert.equal(results5()["s05.vpc.found"].status, "FAIL");
});

test("stage 5: private subnets that use an internet-routed main table fail", async () => {
  config();
  state(variant5);
  fake(stage5Rules({ mainHasInternet: true }));
  assert.equal(await main(["verify", "5"]), 1);
  assert.equal(results5()["s05.routes.private"].status, "FAIL");
  assert.equal(results5()["s05.routes.public"].status, "PASS");
});

test("stage 5: both private subnets in one zone, and a missing gateway, fail", async () => {
  config();
  state(variant5);
  fake(stage5Rules({ privateAz: "eu-west-1a", igw: false }));
  assert.equal(await main(["verify", "5"]), 1);
  const r = results5();
  assert.equal(r["s05.subnets.two-azs"].status, "FAIL");
  assert.equal(r["s05.igw.attached"].status, "FAIL");
  assert.equal(r["s05.routes.public"].status, "FAIL");
});

test("stage 5: cleanup deletes a hand-built VPC in order and leaves a stack's VPC alone", async () => {
  config();
  state(variant5);
  fake([
    { match: ["ec2", "describe-vpcs"], response: { Vpcs: [
      { VpcId: "vpc-hand", Tags: tags("tt-vpc", "05") },
      { VpcId: "vpc-stack", Tags: [...tags("tt-vpc", "05"), { Key: "aws:cloudformation:stack-name", Value: "tt-checkpoint" }] },
    ] } },
    { match: ["ec2", "describe-internet-gateways"], response: { InternetGateways: [{ InternetGatewayId: "igw-1" }] } },
    { match: ["ec2", "describe-subnets"], response: { Subnets: [{ SubnetId: "subnet-1" }] } },
    { match: ["ec2", "describe-route-tables"], response: { RouteTables: [{ RouteTableId: "rtb-main", Associations: [{ Main: true }] }, { RouteTableId: "rtb-pub", Associations: [] }] } },
    { match: ["ec2", "detach-internet-gateway"], text: "" },
    { match: ["ec2", "delete-internet-gateway"], text: "" },
    { match: ["ec2", "delete-subnet"], text: "" },
    { match: ["ec2", "delete-route-table"], text: "" },
    { match: ["ec2", "delete-vpc"], text: "" },
    { match: ["cloudformation", "list-stacks"], response: { StackSummaries: [] } },
    { match: ["resourcegroupstaggingapi", "get-resources"], response: { ResourceTagMappingList: [] } },
  ]);
  const code = await main(["cleanup", "5", "--yes"]);
  assert.equal(code, 0, printed);
  const calls = fs.readFileSync(process.env.LAB_FAKE_AWS_LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const deletes = calls.filter((c) => /^(detach|delete)-/.test(c[1])).map((c) => c[1] + " " + c[c.length - 1]);
  assert.deepEqual(deletes.map((d) => d.split(" ")[0]), ["detach-internet-gateway", "delete-internet-gateway", "delete-subnet", "delete-route-table", "delete-vpc"]);
  assert.ok(!calls.some((c) => c.includes("vpc-stack") && /^(detach|delete)-/.test(c[1])), "the checkpoint stack's VPC is not touched");
});

test("report all starts with one table: every stage with a check, its result or 'not checked'", () => {
  const stages = [{ n: 5, title: "Network" }, { n: 6, title: "Security groups" }, { n: 7, title: "EC2" }];
  const state = { stages: {
    "05": { checkedAt: "2026-12-11T10:00:00Z", results: [{ id: "a", status: "PASS" }, { id: "b", status: "PASS" }] },
    "06": { checkedAt: "2026-12-11T11:00:00Z", results: [{ id: "a", status: "PASS" }, { id: "b", status: "FAIL" }] },
  } };
  const text = summaryTable({ stages, state, config: { accountId: ACCOUNT, region: "eu-west-1", cohort: "c1", learner: "Ana" } });
  assert.match(text, /\| 5 \| Network \| 2\/2 passed \(complete\) \| 2026-12-11T10:00:00Z \|/);
  assert.match(text, /\| 6 \| Security groups \| 1\/2 passed \(needs work\) \|/);
  assert.match(text, /\| 7 \| EC2 \| not checked \| \|/);
  assert.match(text, /1 of 3 stages with a lab check are complete/);
  assert.ok(!text.includes(ACCOUNT));
});
