// Tests for lab cleanup on the billable stages 14–18. AWS is faked; nothing is deleted anywhere.
import { test } from "node:test";
import assert from "node:assert/strict";

import { main } from "../cli.mjs";
import { useLabSandbox, fake, calls } from "./harness.mjs";

const box = useLabSandbox();
process.env.LAB_POLL_MS = "0";
const ops = () => calls().map((c) => `${c[0]} ${c[1]}`);
const noStacks = [
  { match: ["cloudformation", "list-stacks"], response: { StackSummaries: [] } },
  { match: ["resourcegroupstaggingapi", "get-resources"], response: { ResourceTagMappingList: [] } },
];

test("cleanup 14 keeps a final snapshot of tt-db and none of the restore copy", async () => {
  fake([
    { match: ["rds", "describe-db-instances"], contains: "tt-db-restore", response: { DBInstances: [{ DBInstanceIdentifier: "tt-db-restore", DBInstanceStatus: "available" }] } },
    { match: ["rds", "describe-db-instances"], response: { DBInstances: [{ DBInstanceIdentifier: "tt-db", DBInstanceStatus: "available" }] } },
    { match: ["rds", "delete-db-instance"], text: "" },
    { match: ["rds", "wait"], text: "" },
    ...noStacks,
  ]);
  assert.equal(await main(["cleanup", "14", "--yes"]), 0, box.printed);
  const deletes = calls().filter((c) => c[1] === "delete-db-instance");
  assert.deepEqual(deletes.map((c) => c[3]), ["tt-db-restore", "tt-db"]);
  assert.ok(deletes[0].includes("--skip-final-snapshot"));
  assert.ok(deletes[1].some((a) => /^tt-db-final-\d{12}$/.test(a)), "tt-db keeps a dated final snapshot");
  assert.match(box.printed, /final snapshot tt-db-final-<time> is kept/);
});

test("cleanup 14 never switches off deletion protection", async () => {
  fake([
    { match: ["rds", "describe-db-instances"], contains: "tt-db-restore", error: "not found", code: "DBInstanceNotFound" },
    { match: ["rds", "describe-db-instances"], response: { DBInstances: [{ DBInstanceIdentifier: "tt-db", DeletionProtection: true }] } },
    ...noStacks,
  ]);
  assert.notEqual(await main(["cleanup", "14", "--yes"]), 0);
  assert.ok(!ops().some((o) => /delete-db-instance|modify-db-instance/.test(o)));
  assert.match(box.printed, /deletion protection is on/);
});

test("cleanup 16 deletes the ALB, then its target group, server, image, and frees tt-alb-sg", async () => {
  fake([
    { match: ["elbv2", "describe-load-balancers"], response: { LoadBalancers: [{ LoadBalancerArn: "arn:alb" }] } },
    { match: ["elbv2", "describe-target-groups"], response: { TargetGroups: [{ TargetGroupArn: "arn:tg" }] } },
    { match: ["ec2", "describe-instances"], response: { Reservations: [{ Instances: [{ InstanceId: "i-2" }] }] } },
    { match: ["ec2", "describe-images"], response: { Images: [{ ImageId: "ami-1", Name: "tt-web-v1", BlockDeviceMappings: [{ Ebs: { SnapshotId: "snap-1" } }] }] } },
    { match: ["ec2", "describe-vpcs"], response: { Vpcs: [{ VpcId: "vpc-1" }] } },
    { match: ["ec2", "describe-security-groups"], contains: "group-name", response: { SecurityGroups: [{ GroupId: "sg-alb", GroupName: "tt-alb-sg" }] } },
    { match: ["ec2", "describe-security-groups"], response: { SecurityGroups: [
      { GroupId: "sg-alb", GroupName: "tt-alb-sg", IpPermissions: [] },
      { GroupId: "sg-web", GroupName: "tt-web-sg", IpPermissions: [{ IpProtocol: "tcp", FromPort: 80, ToPort: 80, UserIdGroupPairs: [{ GroupId: "sg-alb" }] }, { IpProtocol: "tcp", FromPort: 443, ToPort: 443, IpRanges: [{ CidrIp: "0.0.0.0/0" }] }] },
    ] } },
    { match: ["elbv2"], text: "" },
    { match: ["ec2"], text: "" },
    ...noStacks,
  ]);
  assert.equal(await main(["cleanup", "16", "--yes"]), 0, box.printed);
  const order = ops().filter((o) => /delete|deregister|terminate|revoke|wait/.test(o));
  assert.deepEqual(order, [
    "elbv2 delete-load-balancer", "elbv2 wait", "elbv2 delete-target-group",
    "ec2 terminate-instances", "ec2 wait",
    "ec2 deregister-image", "ec2 delete-snapshot",
    "ec2 revoke-security-group-ingress", "ec2 delete-security-group",
  ]);
  const revoke = calls().find((c) => c[1] === "revoke-security-group-ingress");
  assert.equal(revoke[3], "sg-web");
  assert.deepEqual(JSON.parse(revoke[5]), [{ IpProtocol: "tcp", FromPort: 80, ToPort: 80, UserIdGroupPairs: [{ GroupId: "sg-alb" }] }], "only the rule naming tt-alb-sg goes");
});

test("cleanup 17 does nothing when the group is already gone", async () => {
  fake([
    { match: ["autoscaling", "describe-auto-scaling-groups"], response: { AutoScalingGroups: [] } },
    { match: ["ec2", "describe-launch-templates"], error: "not found", code: "InvalidLaunchTemplateName.NotFoundException" },
    ...noStacks,
  ]);
  assert.equal(await main(["cleanup", "17", "--yes"]), 0, box.printed);
  assert.ok(!ops().some((o) => /delete/.test(o)), "nothing to delete");
});

test("cleanup 17 deletes an existing group with --force-delete", async () => {
  fake([
    { match: ["autoscaling", "describe-auto-scaling-groups"], response: { AutoScalingGroups: [{ AutoScalingGroupName: "tt-web-asg" }] } },
    { match: ["autoscaling", "delete-auto-scaling-group"], text: "" },
    { match: ["ec2", "describe-launch-templates"], response: { LaunchTemplates: [{ LaunchTemplateName: "tt-web-lt" }] } },
    { match: ["ec2", "delete-launch-template"], text: "" },
    ...noStacks,
  ]);
  const code = await main(["cleanup", "17", "--yes"]);
  // The fake always reports the group, so the wait gives up and says so instead of hanging.
  assert.notEqual(code, 0);
  assert.ok(calls().find((c) => c[1] === "delete-auto-scaling-group").includes("--force-delete"));
  assert.match(box.printed, /still deleting after 15 minutes/);
  assert.ok(ops().includes("ec2 delete-launch-template"));
});

test("cleanup 18 removes alarms, dashboard, rule targets then rule, trail, topic and the test group", async () => {
  fake([
    { match: ["cloudwatch", "describe-alarms"], response: { MetricAlarms: [{ AlarmName: "tt-unhealthy-hosts" }, { AlarmName: "tt-alb-5xx" }] } },
    { match: ["cloudwatch", "list-dashboards"], response: { DashboardEntries: [{ DashboardName: "thendral-prod" }] } },
    { match: ["events", "describe-rule"], response: { Name: "tt-sg-changes" } },
    { match: ["events", "list-targets-by-rule"], response: { Targets: [{ Id: "alerts" }] } },
    { match: ["cloudtrail", "describe-trails"], response: { trailList: [{ Name: "tt-trail" }] } },
    { match: ["sns", "list-topics"], response: { Topics: [{ TopicArn: "arn:aws:sns:eu-west-1:111122223333:tt-alerts" }] } },
    { match: ["ec2", "describe-vpcs"], response: { Vpcs: [{ VpcId: "vpc-1" }] } },
    { match: ["ec2", "describe-security-groups"], response: { SecurityGroups: [] } },
    { match: ["cloudwatch"], text: "" },
    { match: ["events"], text: "" },
    { match: ["cloudtrail"], text: "" },
    { match: ["sns"], text: "" },
    ...noStacks,
  ]);
  assert.equal(await main(["cleanup", "18", "--yes"]), 0, box.printed);
  const order = ops().filter((o) => /delete|remove/.test(o));
  assert.deepEqual(order, ["cloudwatch delete-alarms", "cloudwatch delete-dashboards", "events remove-targets", "events delete-rule", "cloudtrail delete-trail", "sns delete-topic"]);
  assert.deepEqual(calls().find((c) => c[1] === "delete-alarms").slice(3, 5), ["tt-unhealthy-hosts", "tt-alb-5xx"], "only alarms that exist");
  assert.match(box.printed, /its S3 bucket and logs stay/);
});

test("cleanup 17 says how many servers are left while the group shuts down", async () => {
  const group = (n) => ({ AutoScalingGroups: [{ AutoScalingGroupName: "tt-web-asg", Instances: Array.from({ length: n }, (_, i) => ({ InstanceId: `i-${i}` })) }] });
  fake([
    { match: ["autoscaling", "describe-auto-scaling-groups"], times: 2, response: group(2) },
    { match: ["autoscaling", "describe-auto-scaling-groups"], times: 2, response: group(1) },
    { match: ["autoscaling", "describe-auto-scaling-groups"], response: { AutoScalingGroups: [] } },
    { match: ["autoscaling", "delete-auto-scaling-group"], text: "" },
    { match: ["ec2", "describe-launch-templates"], error: "x", code: "InvalidLaunchTemplateName.NotFoundException" },
    ...noStacks,
  ]);
  assert.equal(await main(["cleanup", "17", "--yes"]), 0, box.printed);
  assert.match(box.printed, /tt-web-asg: 1 server still shutting down/);
  assert.match(box.printed, /deleted Auto Scaling group tt-web-asg/);
  assert.equal(box.printed.split("still shutting down").length - 1, 1, "only when the number changes");
});
