// Tests for the stage 7, 8 and 10 checks. AWS and HTTP are faked; nothing leaves this machine.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { main, setOutput } from "../cli.mjs";
import { loadState } from "../state.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const IP = "198.51.100.20";
let dir;
let printed;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "lab-stages-"));
  process.env.LAB_HOME = path.join(dir, ".lab");
  process.env.LAB_AWS_BIN = path.join(here, "fake-aws.mjs");
  process.env.LAB_FAKE_AWS = path.join(dir, "fake.json");
  process.env.LAB_FAKE_AWS_LOG = path.join(dir, "calls.log");
  process.env.NO_COLOR = "1";
  delete process.env.LAB_FAKE_HTTP;
  printed = "";
  setOutput((chunk) => {
    printed += chunk;
  });
  fs.mkdirSync(process.env.LAB_HOME, { recursive: true });
  fs.writeFileSync(path.join(process.env.LAB_HOME, "config.json"),
    JSON.stringify({ region: "eu-west-1", profile: null, accountId: "111122223333", learner: "Test", cohort: "c1" }));
});

afterEach(() => {
  setOutput(null);
  fs.rmSync(dir, { recursive: true, force: true });
});

const fake = (rules) => fs.writeFileSync(process.env.LAB_FAKE_AWS, JSON.stringify({ rules }));
const http = (map) => { process.env.LAB_FAKE_HTTP = JSON.stringify(map); };
const results = (n) => Object.fromEntries(loadState().stages[n].results.map((r) => [r.id, r]));
const calls = () => fs.readFileSync(process.env.LAB_FAKE_AWS_LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l));

function web1(extra = {}) {
  return {
    InstanceId: "i-0web1", InstanceType: "t3.micro", State: { Name: "running" }, SubnetId: "subnet-pa",
    PublicIpAddress: IP, MetadataOptions: { HttpTokens: "required" },
    SecurityGroups: [{ GroupId: "sg-web", GroupName: "tt-web-sg" }],
    IamInstanceProfile: { Arn: "arn:aws:iam::111122223333:instance-profile/tt-ec2-ssm-role" },
    Tags: [{ Key: "Name", Value: "tt-web-1" }, { Key: "Project", Value: "ThendralTasks" }, { Key: "Stage", Value: "07" }],
    ...extra,
  };
}
const http80 = { IpProtocol: "tcp", FromPort: 80, ToPort: 80, IpRanges: [{ CidrIp: "0.0.0.0/0" }], Ipv6Ranges: [], UserIdGroupPairs: [], PrefixListIds: [] };
const ssh = { ...http80, FromPort: 22, ToPort: 22 };

function world({ instance = web1(), webRules = [http80], subnetName = "tt-public-a", online = "Online", sessions = 1, policies } = {}) {
  return [
    { match: ["ec2", "describe-instances"], response: { Reservations: instance ? [{ Instances: [instance] }] : [] } },
    { match: ["ec2", "describe-subnets"], response: { Subnets: [{ SubnetId: "subnet-pa", Tags: [{ Key: "Name", Value: subnetName }] }] } },
    { match: ["ec2", "describe-vpcs"], response: { Vpcs: [{ VpcId: "vpc-1", Tags: [{ Key: "Name", Value: "tt-vpc" }] }] } },
    { match: ["ec2", "describe-security-groups"], contains: "tt-web-sg", response: { SecurityGroups: [{ GroupId: "sg-web", GroupName: "tt-web-sg", IpPermissions: webRules }] } },
    { match: ["iam", "get-instance-profile"], response: { InstanceProfile: { Roles: [{ RoleName: "tt-ec2-ssm-role" }] } } },
    { match: ["iam", "list-attached-role-policies"], response: { AttachedPolicies: policies ?? [{ PolicyArn: "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore" }] } },
    { match: ["ssm", "describe-instance-information"], response: { InstanceInformationList: online ? [{ PingStatus: online, AgentVersion: "3.3.0" }] : [] } },
    { match: ["ssm", "describe-sessions"], response: { Sessions: Array.from({ length: sessions }, (_, i) => ({ SessionId: `s-${i}` })) } },
  ];
}

const appUp = {
  [`http://${IP}/`]: { ok: true, status: 200, body: '<html><div id="root"></div></html>' },
  [`http://${IP}/api/health`]: { ok: true, status: 200, body: '{"status":"ok"}' },
  [`http://${IP}/api/info`]: { ok: true, status: 200, body: '{"storage":"postgres","version":"v10.0"}' },
};

test("stage 7: a correct tt-web-1 passes", async () => {
  fake(world());
  http(appUp);
  assert.equal(await main(["verify", "7"]), 0, printed);
  assert.ok(Object.values(results("07")).every((r) => r.status === "PASS"), printed);
});

test("stage 7: the launch wizard's group, IMDSv1 and SSH fail with hints", async () => {
  fake(world({
    instance: web1({ MetadataOptions: { HttpTokens: "optional" }, SecurityGroups: [{ GroupName: "tt-web-sg" }, { GroupName: "launch-wizard-1" }] }),
    webRules: [http80, ssh],
  }));
  http(appUp);
  assert.equal(await main(["verify", "7"]), 1);
  const r = results("07");
  assert.equal(r["s07.instance.imdsv2"].status, "FAIL");
  assert.match(r["s07.instance.security-group"].hint, /launch-wizard/);
  assert.match(r["s07.sg.no-ssh"].detail, /TCP 22 from 0\.0\.0\.0\/0/);
  assert.equal(r["s07.http.placeholder"].status, "PASS");
});

test("stage 7: the spaced tag spelling and a bigger type are reported", async () => {
  fake(world({ instance: web1({ InstanceType: "m5.large", Tags: [{ Key: "Name", Value: "tt-web-1" }, { Key: "Project", Value: "Thendral Tasks" }, { Key: "Stage", Value: "7" }] }) }));
  http(appUp);
  assert.equal(await main(["verify", "7"]), 1);
  const r = results("07");
  assert.equal(r["s07.instance.type"].status, "WARN");
  assert.match(r["s07.instance.tags"].detail, /expected ThendralTasks/);
  assert.doesNotMatch(r["s07.instance.tags"].detail, /Stage/, "Stage 7 written as 7 is accepted");
});

test("stage 7: a stopped server skips the page check; a missing one skips the rest", async () => {
  fake(world({ instance: web1({ State: { Name: "stopped" } }) }));
  await main(["verify", "7"]);
  assert.equal(results("07")["s07.http.placeholder"].status, "SKIP");
  fake(world({ instance: null }));
  assert.equal(await main(["verify", "7"]), 1);
  const r = results("07");
  assert.equal(r["s07.instance.found"].status, "FAIL");
  assert.equal(r["s07.instance.imdsv2"].status, "SKIP");
});

test("stage 8: a managed server reached by Session Manager passes", async () => {
  fake(world());
  assert.equal(await main(["verify", "8"]), 0, printed);
});

test("stage 8: a missing policy and no sessions fail", async () => {
  fake(world({ policies: [], online: null, sessions: 0 }));
  assert.equal(await main(["verify", "8"]), 1);
  const r = results("08");
  assert.equal(r["s08.profile.policy"].status, "FAIL");
  assert.match(r["s08.ssm.online"].hint, /role/);
  assert.equal(r["s08.ssm.session"].status, "FAIL");
});

test("stage 10: the deployed app passes", async () => {
  fake(world());
  http(appUp);
  assert.equal(await main(["verify", "10"]), 0, printed);
});

test("stage 10: a 502, memory storage, the placeholder and an open API port fail", async () => {
  fake(world({ webRules: [http80, { ...http80, FromPort: 3000, ToPort: 3000 }] }));
  http({
    [`http://${IP}/`]: { ok: true, status: 200, body: "<h1>Thendral Tasks</h1>" },
    [`http://${IP}/api/health`]: { ok: false, status: 502, body: "Bad Gateway" },
    [`http://${IP}/api/info`]: { ok: true, status: 200, body: '{"storage":"memory","version":"1.0.0"}' },
  });
  assert.equal(await main(["verify", "10"]), 1);
  const r = results("10");
  assert.match(r["s10.http.health"].detail, /502/);
  assert.equal(r["s10.http.storage"].status, "FAIL");
  assert.match(r["s10.http.frontend"].detail, /placeholder/);
  assert.match(r["s10.sg.closed"].detail, /3000/);
});

test("stage numbers up to 28 are accepted; 29 is not", async () => {
  fake([]);
  assert.equal(await main(["verify", "29"]), 2);
  assert.match(printed, /from 1 to 28/);
});

test("cleanup 7 terminates tt-web-1 and waits for it", async () => {
  fake([
    { match: ["ec2", "describe-instances"], response: { Reservations: [{ Instances: [web1()] }] } },
    { match: ["ec2", "terminate-instances"], text: "" },
    { match: ["ec2", "wait", "instance-terminated"], text: "" },
    { match: ["cloudformation", "list-stacks"], response: { StackSummaries: [] } },
    { match: ["resourcegroupstaggingapi", "get-resources"], response: { ResourceTagMappingList: [] } },
  ]);
  assert.equal(await main(["cleanup", "7", "--yes"]), 0, printed);
  const ops = calls().map((c) => c[1]);
  assert.ok(ops.indexOf("terminate-instances") < ops.indexOf("wait"), "terminate, then wait");
  assert.ok(calls().some((c) => c.includes("i-0web1") && c[1] === "terminate-instances"));
});
