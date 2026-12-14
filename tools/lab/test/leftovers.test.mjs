// Tests for `lab leftovers` (finding untagged course resources by name) and the security group retry.
import { test } from "node:test";
import assert from "node:assert/strict";

import { main } from "../cli.mjs";
import { useLabSandbox, fake, calls } from "./harness.mjs";

const box = useLabSandbox();
process.env.LAB_POLL_MS = "0";

// Everything absent unless a test puts a rule in front of these.
const empty = [
  { match: ["resourcegroupstaggingapi", "get-resources"], response: { ResourceTagMappingList: [] } },
  { match: ["cloudformation", "list-stacks"], response: { StackSummaries: [] } },
  { match: ["sts", "get-caller-identity"], response: { Account: "111122223333" } },
  { match: ["ec2", "describe-vpcs"], response: { Vpcs: [] } },
  { match: ["ec2", "describe-instances"], response: { Reservations: [] } },
  { match: ["ec2", "describe-images"], response: { Images: [] } },
  { match: ["ec2", "describe-launch-templates"], error: "x", code: "InvalidLaunchTemplateName.NotFoundException" },
  { match: ["rds", "describe-db-instances"], error: "x", code: "DBInstanceNotFound" },
  { match: ["elbv2", "describe-load-balancers"], error: "x", code: "LoadBalancerNotFound" },
  { match: ["elbv2", "describe-target-groups"], error: "x", code: "TargetGroupNotFound" },
  { match: ["autoscaling", "describe-auto-scaling-groups"], response: { AutoScalingGroups: [] } },
  { match: ["cloudwatch", "describe-alarms"], response: { MetricAlarms: [] } },
  { match: ["cloudwatch", "list-dashboards"], response: { DashboardEntries: [] } },
  { match: ["events", "describe-rule"], error: "x", code: "ResourceNotFoundException" },
  { match: ["cloudtrail", "describe-trails"], response: { trailList: [] } },
  { match: ["sns", "list-topics"], response: { Topics: [] } },
  { match: ["s3api", "head-bucket"], error: "Not Found", code: "404" },
  { match: ["deploy", "get-application"], error: "x", code: "ApplicationDoesNotExistException" },
  { match: ["iam", "get-role"], error: "x", code: "NoSuchEntity" },
  { match: ["ecs", "describe-services"], error: "x", code: "ClusterNotFoundException" },
  { match: ["ecs", "describe-clusters"], response: { clusters: [] } },
  { match: ["logs", "describe-log-groups"], response: { logGroups: [] } },
  { match: ["ecr", "describe-repositories"], error: "x", code: "RepositoryNotFoundException" },
  { match: ["cloudfront", "list-distributions"], response: { DistributionList: {} } },
  { match: ["wafv2", "list-web-acls"], response: { WebACLs: [] } },
  { match: ["eks", "describe-cluster"], error: "x", code: "ResourceNotFoundException" },
];

test("leftovers: a clean account passes", async () => {
  fake(empty);
  assert.equal(await main(["leftovers"]), 0, box.printed);
  assert.match(box.printed, /No course resources found/);
});

test("leftovers finds untagged resources by name, says how each is billed, and only reads", async () => {
  fake([
    { match: ["rds", "describe-db-instances"], contains: "tt-db-restore", error: "x", code: "DBInstanceNotFound" },
    { match: ["rds", "describe-db-instances"], response: { DBInstances: [{ DBInstanceStatus: "available" }] } },
    { match: ["elbv2", "describe-load-balancers"], response: { LoadBalancers: [{}] } },
    { match: ["cloudfront", "list-distributions"], response: { DistributionList: { Items: [{ Id: "E1", Enabled: true, Origins: { Items: [{ DomainName: "tt-frontend-111122223333.s3.amazonaws.com" }] } }] } } },
    { match: ["iam", "get-role"], contains: "tt-github-deploy", response: { Role: {} } },
    { match: ["eks", "describe-cluster"], response: { cluster: { status: "ACTIVE" } } },
    { match: ["ec2", "describe-instances"], response: { Reservations: [{ Instances: [{ InstanceId: "i-1", State: { Name: "stopped" }, Tags: [{ Key: "Name", Value: "tt-web-1" }] }] }] } },
    ...empty,
  ]);
  assert.equal(await main(["leftovers"]), 1);
  const p = box.printed;
  assert.match(p, /stage 14 {2}database tt-db \(available\) {2}\[billed hourly\]/);
  assert.match(p, /stage 16 {2}load balancer tt-alb {2}\[billed hourly\]/);
  assert.match(p, /stage 25 {2}EKS cluster tt-eks \(ACTIVE\) {2}\[billed hourly\]/);
  assert.match(p, /stage 26 {2}CloudFront distribution E1/);
  assert.match(p, /stage 21 {2}IAM role tt-github-deploy {2}\[free\]/);
  assert.match(p, /tt-web-1 \(i-1, stopped\) {2}\[storage, billed monthly \(its disk\)\]/);
  assert.match(p, /3 of these cost money every hour/);
  assert.ok(p.indexOf("stage 25") < p.indexOf("stage 14"), "newest stage first");
  assert.ok(!calls().some((c) => /^(delete|terminate|deregister|remove|update|modify|revoke|detach)/.test(c[1])), "leftovers never changes anything");
});

test("cleanup retries a security group that is still in use, then gives up with the reason", async () => {
  fake([
    { match: ["resourcegroupstaggingapi", "get-resources"], response: { ResourceTagMappingList: [] } },
    { match: ["cloudformation", "list-stacks"], response: { StackSummaries: [] } },
    { match: ["ec2", "describe-vpcs"], response: { Vpcs: [{ VpcId: "vpc-1" }] } },
    { match: ["ec2", "describe-security-groups"], contains: "tt-db-sg", response: { SecurityGroups: [{ GroupId: "sg-db" }] } },
    { match: ["ec2", "describe-security-groups"], contains: "tt-web-sg", response: { SecurityGroups: [{ GroupId: "sg-web" }] } },
    { match: ["ec2", "delete-security-group"], contains: "sg-db", times: 2, error: "resource sg-db has a dependent object", code: "DependencyViolation" },
    { match: ["ec2", "delete-security-group"], contains: "sg-db", text: "" },
    { match: ["ec2", "delete-security-group"], contains: "sg-web", error: "still in use", code: "DependencyViolation" },
  ]);
  const code = await main(["cleanup", "6", "--yes"]);
  const deletes = calls().filter((c) => c[1] === "delete-security-group").map((c) => c[3]);
  assert.deepEqual(deletes.filter((g) => g === "sg-db").length, 3, "two refusals, then deleted");
  assert.equal(deletes.filter((g) => g === "sg-web").length, 7, "gives up after 7 tries");
  assert.notEqual(code, 0);
  assert.match(box.printed, /deleted security group tt-db-sg/);
  assert.match(box.printed, /still in use/);
});
