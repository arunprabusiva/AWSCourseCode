// Tests for the stage 14, 16, 17 and 18 checks. AWS and HTTP are faked; nothing leaves this machine.
import { test } from "node:test";
import assert from "node:assert/strict";

import { main } from "../cli.mjs";
import { useLabSandbox, fake, http, results, tcp } from "./harness.mjs";

const box = useLabSandbox();
const names = { "sg-web": "tt-web-sg", "sg-db": "tt-db-sg", "sg-alb": "tt-alb-sg", "sg-default": "default" };
const vpcAndGroups = (groups) => [
  { match: ["ec2", "describe-security-groups"], contains: "--group-ids", response: { SecurityGroups: Object.entries(names).map(([GroupId, GroupName]) => ({ GroupId, GroupName })) } },
  { match: ["ec2", "describe-vpcs"], response: { Vpcs: [{ VpcId: "vpc-1" }] } },
  ...Object.entries(groups).map(([name, sg]) => ({ match: ["ec2", "describe-security-groups"], contains: `Values=${name}`, response: { SecurityGroups: sg ? [sg] : [] } })),
];

// ---- stage 14 ---------------------------------------------------------------

function ttDb(extra = {}) {
  return {
    DBInstanceIdentifier: "tt-db", Engine: "postgres", EngineVersion: "16.4", DBInstanceClass: "db.t4g.micro", DBInstanceStatus: "available",
    PubliclyAccessible: false, StorageEncrypted: true, KmsKeyId: "arn:aws:kms:eu-west-1:111122223333:key/abc", BackupRetentionPeriod: 7,
    MasterUserSecret: { SecretArn: "arn:aws:secretsmanager:eu-west-1:111122223333:secret:rds!db-1", SecretStatus: "active" },
    VpcSecurityGroups: [{ VpcSecurityGroupId: "sg-db" }],
    ...extra,
  };
}
const dbSg = (rules) => ({ "tt-db-sg": { GroupId: "sg-db", IpPermissions: rules } });

test("stage 14: a correct tt-db passes", async () => {
  fake([{ match: ["rds", "describe-db-instances"], response: { DBInstances: [ttDb()] } }, ...vpcAndGroups(dbSg([tcp(5432, "sg-web")]))]);
  assert.equal(await main(["verify", "14"]), 0, box.printed);
  assert.match(results("14")["s14.sg.app-only"].detail, /tt-web-sg/);
});

test("stage 14: public, unencrypted, no backups, a typed password and a CIDR rule all fail", async () => {
  fake([
    { match: ["rds", "describe-db-instances"], response: { DBInstances: [ttDb({ PubliclyAccessible: true, StorageEncrypted: false, BackupRetentionPeriod: 0, MasterUserSecret: undefined, DBInstanceClass: "db.m5.large", VpcSecurityGroups: [{ VpcSecurityGroupId: "sg-db" }, { VpcSecurityGroupId: "sg-default" }] })] } },
    ...vpcAndGroups(dbSg([tcp(5432, "10.0.0.0/16")])),
  ]);
  assert.equal(await main(["verify", "14"]), 1);
  const r = results("14");
  for (const id of ["private", "encrypted", "backups", "secret", "security-group"]) assert.equal(r[`s14.db.${id}`].status, "FAIL", id);
  assert.equal(r["s14.db.class"].status, "WARN");
  assert.match(r["s14.db.encrypted"].hint, /cannot be turned on later/);
  assert.match(r["s14.db.security-group"].detail, /tt-db-sg, default/);
  assert.match(r["s14.sg.app-only"].detail, /10\.0\.0\.0\/16/);
});

test("stage 14: a missing database fails once and skips the rest", async () => {
  fake([{ match: ["rds", "describe-db-instances"], error: "DBInstance tt-db not found.", code: "DBInstanceNotFound" }, ...vpcAndGroups(dbSg([tcp(5432, "sg-web")]))]);
  assert.equal(await main(["verify", "14"]), 1);
  const r = results("14");
  assert.equal(r["s14.db.found"].status, "FAIL");
  assert.equal(r["s14.db.private"].status, "SKIP");
});

// ---- stage 16 ---------------------------------------------------------------

const ALB = { LoadBalancerArn: "arn:alb", DNSName: "tt-alb-1.eu-west-1.elb.amazonaws.com", Scheme: "internet-facing", State: { Code: "active" }, AvailabilityZones: [{ ZoneName: "eu-west-1a" }, { ZoneName: "eu-west-1b" }] };
const TG = { TargetGroupArn: "arn:tg", HealthCheckPath: "/api/health", HealthCheckIntervalSeconds: 10, HealthyThresholdCount: 2, UnhealthyThresholdCount: 2 };
const target = (id, zone, state = "healthy", reason) => ({ Target: { Id: id, AvailabilityZone: zone }, TargetHealth: { State: state, ...(reason ? { Reason: reason } : {}) } });

function stage16({ alb = ALB, tg = TG, targets = [target("i-1", "eu-west-1a"), target("i-2", "eu-west-1b")], web = [tcp(80, "sg-alb")], extra = [] } = {}) {
  return [
    ...extra,
    { match: ["elbv2", "describe-load-balancers"], ...(alb ? { response: { LoadBalancers: [alb] } } : { error: "not found", code: "LoadBalancerNotFound" }) },
    { match: ["elbv2", "describe-target-groups"], response: { TargetGroups: [tg] } },
    { match: ["elbv2", "describe-listeners"], response: { Listeners: [{ Port: 80, DefaultActions: [{ Type: "forward", TargetGroupArn: "arn:tg" }] }] } },
    { match: ["elbv2", "describe-target-health"], response: { TargetHealthDescriptions: targets } },
    ...vpcAndGroups({ "tt-web-sg": { GroupId: "sg-web", IpPermissions: web }, "tt-alb-sg": { GroupId: "sg-alb", IpPermissions: [tcp(80)] } }),
  ];
}
const albUp = { [`http://${ALB.DNSName}/api/health`]: { ok: true, status: 200, body: '{"status":"ok"}' } };

test("stage 16: tt-alb in front of two healthy servers passes", async () => {
  fake(stage16());
  http(albUp);
  assert.equal(await main(["verify", "16"]), 0, box.printed);
});

test("stage 16: the side door, an unhealthy target and a wrong path fail with reasons", async () => {
  fake(stage16({
    tg: { ...TG, HealthCheckPath: "/" },
    targets: [target("i-1", "eu-west-1a"), target("i-2", "eu-west-1b", "unhealthy", "Target.Timeout")],
    web: [tcp(80, "sg-alb"), tcp(80)],
  }));
  http({ [`http://${ALB.DNSName}/api/health`]: { ok: false, status: 503, body: "" } });
  assert.equal(await main(["verify", "16"]), 1);
  const r = results("16");
  assert.equal(r["s16.tg.health-check"].status, "FAIL");
  assert.match(r["s16.tg.healthy"].detail, /i-2: unhealthy \(Target\.Timeout\)/);
  assert.match(r["s16.sg.side-door"].detail, /0\.0\.0\.0\/0: a side door/);
  assert.match(r["s16.http.through-alb"].hint, /503: no healthy targets/);
});

test("stage 16: an ALB that cannot reach the servers is explained", async () => {
  fake(stage16({ web: [tcp(80, "203.0.113.5/32")] }));
  http(albUp);
  assert.equal(await main(["verify", "16"]), 1);
  assert.match(results("16")["s16.sg.side-door"].detail, /no HTTP rule from tt-alb-sg/);
});

// ---- stage 17 ---------------------------------------------------------------

const ASG = {
  AutoScalingGroupName: "tt-web-asg", LaunchTemplate: { LaunchTemplateName: "tt-web-lt", Version: "$Latest" },
  MinSize: 2, DesiredCapacity: 2, MaxSize: 6, AvailabilityZones: ["eu-west-1a", "eu-west-1b"],
  HealthCheckType: "ELB", HealthCheckGracePeriod: 120, TargetGroupARNs: ["arn:tg"],
  Instances: [{ InstanceId: "i-a" }, { InstanceId: "i-b" }],
};
function stage17({ asg = ASG, pets = [] } = {}) {
  return [
    { match: ["autoscaling", "describe-auto-scaling-groups"], response: { AutoScalingGroups: asg ? [asg] : [] } },
    { match: ["elbv2", "describe-target-groups"], response: { TargetGroups: [TG] } },
    { match: ["elbv2", "describe-target-health"], response: { TargetHealthDescriptions: [target("i-a", "eu-west-1a"), target("i-b", "eu-west-1b")] } },
    ...["tt-web-1", "tt-web-2"].map((n) => ({ match: ["ec2", "describe-instances"], contains: `Values=${n}`, response: { Reservations: pets.includes(n) ? [{ Instances: [{ InstanceId: `i-${n}` }] }] : [] } })),
  ];
}

test("stage 17: a self-healing group with the pets retired passes", async () => {
  fake(stage17());
  assert.equal(await main(["verify", "17"]), 0, box.printed);
});

test("stage 17: EC2-only health checks, one zone, no cap and a leftover pet fail", async () => {
  fake(stage17({ asg: { ...ASG, HealthCheckType: "EC2", AvailabilityZones: ["eu-west-1a"], MaxSize: 20 }, pets: ["tt-web-2"] }));
  assert.equal(await main(["verify", "17"]), 1);
  const r = results("17");
  assert.match(r["s17.asg.elb-health"].hint, /Nginx stopped stays in service/);
  assert.equal(r["s17.asg.zones"].status, "FAIL");
  assert.equal(r["s17.asg.size"].status, "FAIL");
  assert.match(r["s17.pets.gone"].detail, /^tt-web-2 still exists\./);
});

// ---- stage 18 ---------------------------------------------------------------

const TOPIC = "arn:aws:sns:eu-west-1:111122223333:tt-alerts";
const alarm = (AlarmName, MetricName, extra = {}) => ({ AlarmName, MetricName, StateValue: "OK", AlarmActions: [TOPIC], OKActions: [TOPIC], TreatMissingData: "notBreaching", ...extra });
function stage18({ subs = [{ Protocol: "email", SubscriptionArn: `${TOPIC}:sub-1` }], alarms, trail = { IsLogging: true }, testSg = null, rule = { State: "ENABLED", EventPattern: '{"detail":{"eventName":["AuthorizeSecurityGroupIngress"]}}' } } = {}) {
  return [
    { match: ["sns", "list-topics"], response: { Topics: [{ TopicArn: "arn:aws:sns:eu-west-1:111122223333:other" }, { TopicArn: TOPIC }] } },
    { match: ["sns", "list-subscriptions-by-topic"], response: { Subscriptions: subs } },
    { match: ["cloudwatch", "describe-alarms"], response: { MetricAlarms: alarms ?? [alarm("tt-unhealthy-hosts", "UnHealthyHostCount"), alarm("tt-alb-5xx", "HTTPCode_ELB_5XX_Count"), alarm("tt-db-storage", "FreeStorageSpace", { TreatMissingData: "missing" })] } },
    { match: ["cloudwatch", "list-dashboards"], response: { DashboardEntries: [{ DashboardName: "thendral-prod" }] } },
    { match: ["cloudtrail", "describe-trails"], response: { trailList: [{ Name: "tt-trail", TrailARN: "arn:trail", IsMultiRegionTrail: true, S3BucketName: "tt-trail-logs" }] } },
    { match: ["cloudtrail", "get-trail-status"], response: trail },
    { match: ["events", "describe-rule"], response: rule },
    { match: ["events", "list-targets-by-rule"], response: { Targets: [{ Arn: TOPIC }] } },
    ...vpcAndGroups({ "tt-test-sg": testSg }),
  ];
}

test("stage 18: alarms that reach a person, a trail and the change alert pass", async () => {
  fake(stage18());
  assert.equal(await main(["verify", "18"]), 0, box.printed);
});

test("stage 18: an unconfirmed email, a silent alarm, a stopped trail and the leftover test group fail", async () => {
  fake(stage18({
    subs: [{ Protocol: "email", SubscriptionArn: "PendingConfirmation" }],
    alarms: [alarm("tt-unhealthy-hosts", "UnHealthyHostCount", { OKActions: [] }), alarm("tt-alb-5xx", "HTTPCode_ELB_5XX_Count", { AlarmActions: [] })],
    trail: { IsLogging: false },
    testSg: { GroupId: "sg-test", IpPermissions: [tcp(22)] },
  }));
  assert.equal(await main(["verify", "18"]), 1);
  const r = results("18");
  assert.match(r["s18.sns.confirmed"].detail, /PendingConfirmation/);
  assert.match(r["s18.alarm.unhealthy-hosts"].detail, /recovers/);
  assert.match(r["s18.alarm.alb-5xx"].detail, /does not notify tt-alerts/);
  assert.match(r["s18.alarm.db-storage"].detail, /No alarm named tt-db-storage/);
  assert.match(r["s18.trail.logging"].detail, /not logging/);
  assert.equal(r["s18.test-sg.deleted"].status, "FAIL");
  assert.equal(r["s18.events.sg-changes"].status, "PASS");
});
