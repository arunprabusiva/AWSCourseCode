// Tests for the stage 11, 19, 22, 25 and 28 checks. AWS and HTTP are faked; nothing leaves this machine.
import { test } from "node:test";
import assert from "node:assert/strict";

import { main } from "../cli.mjs";
import { useLabSandbox, fake, http, results, tcp } from "./harness.mjs";

const box = useLabSandbox();
const doc = (...Statement) => ({ Version: "2012-10-17", Statement });

// ---- stage 11 ---------------------------------------------------------------

const WEB_IP = "198.51.100.40";
function stage11({ apiIp, dbRules, apiRules = [tcp(3000, "sg-web")], route = null, assoc = true } = {}) {
  http({ [`http://${WEB_IP}/api/info`]: { ok: true, status: 200, body: '{"storage":"postgres","environment":"test"}' } });
  const inst = (name, extra) => ({ match: ["ec2", "describe-instances"], contains: `Values=${name}`, response: { Reservations: [{ Instances: [{ InstanceId: `i-${name}`, State: { Name: "running" }, PrivateIpAddress: "10.0.10.5", ...extra }] }] } });
  return [
    inst("tt-test-api", apiIp ? { PublicIpAddress: apiIp } : {}),
    inst("tt-test-db", {}),
    inst("tt-test-web", { PublicIpAddress: WEB_IP }),
    { match: ["ec2", "describe-route-tables"], response: { RouteTables: [{ Routes: [{ DestinationCidrBlock: "10.0.0.0/16", GatewayId: "local" }, ...(route ? [route] : [])], Associations: assoc ? [{ SubnetId: "subnet-pa" }, { SubnetId: "subnet-pb" }] : [{ Main: true }] }] } },
    { match: ["ec2", "describe-security-groups"], contains: "--group-ids", response: { SecurityGroups: [{ GroupId: "sg-web", GroupName: "tt-web-sg" }, { GroupId: "sg-api", GroupName: "tt-api-sg" }] } },
    { match: ["ec2", "describe-vpcs"], response: { Vpcs: [{ VpcId: "vpc-1" }] } },
    { match: ["ec2", "describe-security-groups"], contains: "Values=tt-db-sg", response: { SecurityGroups: [{ GroupId: "sg-db", IpPermissions: dbRules ?? [tcp(5432, "sg-api"), tcp(22, "sg-eice")] }] } },
    { match: ["ec2", "describe-security-groups"], contains: "Values=tt-api-sg", response: { SecurityGroups: [{ GroupId: "sg-api", IpPermissions: apiRules }] } },
    { match: ["ec2", "describe-security-groups"], contains: "Values=tt-eice-sg", response: { SecurityGroups: [{ GroupId: "sg-eice", IpPermissions: [] }] } },
  ];
}

test("stage 11: three separated tiers pass", async () => {
  fake(stage11());
  assert.equal(await main(["verify", "11"]), 0, box.printed);
});

test("stage 11: a public API server, an internet route, the web tier on the database and an open API fail", async () => {
  fake(stage11({ apiIp: "203.0.113.9", route: { DestinationCidrBlock: "0.0.0.0/0", GatewayId: "igw-1" }, dbRules: [tcp(5432, "sg-api"), tcp(5432, "sg-web")], apiRules: [tcp(3000)] }));
  assert.equal(await main(["verify", "11"]), 1);
  const r = results("11");
  assert.match(r["s11.api.private"].detail, /203\.0\.113\.9/);
  assert.equal(r["s11.db.private"].status, "PASS");
  assert.match(r["s11.route.private"].detail, /igw-1/);
  assert.match(r["s11.sg.db"].detail, /5432 from tt-web-sg/);
  assert.match(r["s11.sg.api"].detail, /3000 from anywhere/);
});

// ---- stage 19 ---------------------------------------------------------------

const FN_ARN = "arn:aws:lambda:eu-west-1:111122223333:function:tt-weekly-export";
function stage19({ env, put = "arn:aws:s3:::tt-exports-111122223333/exports/*", state = "ENABLED", objects = 1, alarms } = {}) {
  return [
    { match: ["lambda", "get-function"], response: { Configuration: { FunctionArn: FN_ARN, Runtime: "python3.13", Timeout: 30, Role: "arn:aws:iam::111122223333:role/service-role/tt-weekly-export-role", Environment: { Variables: env ?? { API_URL: "http://tt-alb", EXPORT_BUCKET: "tt-exports-111122223333", TOPIC_ARN: "arn:sns" } } } } },
    { match: ["iam", "list-role-policies"], response: { PolicyNames: ["tt-weekly-export-access"] } },
    { match: ["iam", "get-role-policy"], response: { PolicyDocument: doc({ Effect: "Allow", Action: "s3:PutObject", Resource: put }, { Effect: "Allow", Action: "sns:Publish", Resource: "arn:sns" }) } },
    { match: ["scheduler", "get-schedule"], response: { State: state, ScheduleExpression: "cron(30 8 ? * MON *)", ScheduleExpressionTimezone: "Asia/Kolkata", Target: { Arn: FN_ARN } } },
    { match: ["s3api", "get-public-access-block"], response: { PublicAccessBlockConfiguration: { BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: true } } },
    { match: ["s3api", "list-objects-v2"], response: objects ? { Contents: [{ Key: "exports/2026-W50.csv" }] } : {} },
    { match: ["cloudwatch", "describe-alarms-for-metric"], response: { MetricAlarms: alarms ?? [{ AlarmName: "tt-export-errors", StateValue: "OK", AlarmActions: ["arn:sns"] }] } },
  ];
}

test("stage 19: a scheduled, scoped, alarmed export passes", async () => {
  fake(stage19());
  assert.equal(await main(["verify", "19"]), 0, box.printed);
});

test("stage 19: a password in the environment, a bucket-wide PutObject, no export and no alarm fail; a disabled schedule warns", async () => {
  fake(stage19({ env: { API_URL: "x", EXPORT_BUCKET: "b", TOPIC_ARN: "t", DB_PASSWORD: "x" }, put: "arn:aws:s3:::tt-exports-111122223333/*", state: "DISABLED", objects: 0, alarms: [] }));
  assert.equal(await main(["verify", "19"]), 1);
  const r = results("19");
  assert.match(r["s19.function.found"].detail, /DB_PASSWORD/);
  assert.match(r["s19.role.scoped"].detail, /only …\/exports\/\* is needed/);
  assert.equal(r["s19.schedule.enabled"].status, "WARN");
  assert.equal(r["s19.bucket.export"].status, "FAIL");
  assert.equal(r["s19.alarm.errors"].status, "FAIL");
});

// ---- stage 22 ---------------------------------------------------------------

function stage22({ repo = { imageTagMutability: "IMMUTABLE", imageScanningConfiguration: { scanOnPush: true } }, images } = {}) {
  return [
    { match: ["ecr", "describe-repositories"], ...(repo ? { response: { repositories: [repo] } } : { error: "nope", code: "RepositoryNotFoundException" }) },
    { match: ["ecr", "describe-images"], response: { imageDetails: images ?? [{ imageTags: ["3f2a9c1"], imagePushedAt: "2026-12-14T08:00:00Z", imageScanFindingsSummary: { findingSeverityCounts: { HIGH: 1 } } }] } },
  ];
}

test("stage 22: an immutable, scanned repository with a commit-tagged image passes", async () => {
  fake(stage22());
  assert.equal(await main(["verify", "22"]), 0, box.printed);
});

test("stage 22: mutable tags, no scanning and only :latest fail; critical findings warn", async () => {
  fake(stage22({ repo: { imageTagMutability: "MUTABLE", imageScanningConfiguration: { scanOnPush: false } }, images: [{ imageTags: ["latest"] }] }));
  assert.equal(await main(["verify", "22"]), 1);
  const r = results("22");
  assert.equal(r["s22.repo.immutable"].status, "FAIL");
  assert.equal(r["s22.repo.scan"].status, "FAIL");
  assert.match(r["s22.image.commit-tag"].detail, /tagged latest, none with a commit/);
  fake(stage22({ images: [{ imageTags: ["3f2a9c1"], imageScanFindingsSummary: { findingSeverityCounts: { CRITICAL: 2 } } }] }));
  await main(["verify", "22"]);
  assert.equal(results("22")["s22.image.commit-tag"].status, "WARN");
});

// ---- stage 25 ---------------------------------------------------------------

test("stage 25: nothing left after the lab passes", async () => {
  fake([
    { match: ["eks", "describe-cluster"], error: "No cluster found", code: "ResourceNotFoundException" },
    { match: ["cloudformation", "list-stacks"], response: { StackSummaries: [{ StackName: "tt-checkpoint", StackStatus: "CREATE_COMPLETE" }] } },
    { match: ["ec2", "describe-nat-gateways"], response: { NatGateways: [] } },
    { match: ["ec2", "describe-volumes"], response: { Volumes: [] } },
  ]);
  assert.equal(await main(["verify", "25"]), 0, box.printed);
});

test("stage 25: a live cluster, a stuck stack, a NAT gateway and an orphaned volume fail", async () => {
  fake([
    { match: ["eks", "describe-cluster"], response: { cluster: { status: "ACTIVE" } } },
    { match: ["cloudformation", "list-stacks"], response: { StackSummaries: [{ StackName: "eksctl-tt-eks-cluster", StackStatus: "DELETE_FAILED" }] } },
    { match: ["ec2", "describe-nat-gateways"], response: { NatGateways: [{ NatGatewayId: "nat-1" }] } },
    { match: ["ec2", "describe-volumes"], response: { Volumes: [{ VolumeId: "vol-1", Size: 1 }] } },
  ]);
  assert.equal(await main(["verify", "25"]), 1);
  const r = results("25");
  assert.match(r["s25.cluster.deleted"].detail, /ACTIVE/);
  assert.match(r["s25.stacks.deleted"].hint, /DELETE_FAILED usually means/);
  assert.match(r["s25.nat.deleted"].detail, /nat-1/);
  assert.match(r["s25.volumes.deleted"].detail, /vol-1 1 GiB/);
});

// ---- stage 28 ---------------------------------------------------------------

test("stage 28 runs the final-architecture checks from six stages, under its own ids", async () => {
  fake([]); // no rules: every AWS call fails, so every check reports an error, which is enough to see the list
  await main(["verify", "28"]);
  const ids = Object.keys(results("28"));
  assert.equal(ids.length, 30);
  assert.ok(ids.every((id) => /^s28\.s(14|18|21|23|26|27)\./.test(id)), ids.join(" "));
  assert.ok(ids.includes("s28.s21.role.trust") && !ids.some((id) => id.includes("dg.")), "only the OIDC part of stage 21");
});
