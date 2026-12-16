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
  { match: ["iam", "get-user"], error: "x", code: "NoSuchEntity" },
  { match: ["iam", "get-group"], error: "x", code: "NoSuchEntity" },
  { match: ["efs", "describe-file-systems"], response: { FileSystems: [] } },
  { match: ["s3api", "list-buckets"], response: { Buckets: [] } },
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
    { match: ["rds", "describe-db-instances"], response: { DBInstances: [{ DBInstanceStatus: "available", DBInstanceClass: "db.t4g.micro", MultiAZ: false }] } },
    { match: ["elbv2", "describe-load-balancers"], response: { LoadBalancers: [{}] } },
    { match: ["cloudfront", "list-distributions"], response: { DistributionList: { Items: [{ Id: "E1", Enabled: true, Origins: { Items: [{ DomainName: "tt-frontend-111122223333.s3.amazonaws.com" }] } }] } } },
    { match: ["iam", "get-role"], contains: "tt-github-deploy", response: { Role: {} } },
    { match: ["eks", "describe-cluster"], response: { cluster: { status: "ACTIVE" } } },
    { match: ["ec2", "describe-instances"], response: { Reservations: [{ Instances: [{ InstanceId: "i-1", State: { Name: "stopped" }, Tags: [{ Key: "Name", Value: "tt-web-1" }] }] }] } },
    ...empty,
  ]);
  assert.equal(await main(["leftovers"]), 1);
  const p = box.printed;
  assert.match(p, /stage 14 {2}database tt-db \(available\) {2}\[billed hourly, about \$0\.016 an hour\]/);
  assert.match(p, /stage 16 {2}load balancer tt-alb {2}\[billed hourly, about \$0\.023 an hour\]/);
  assert.match(p, /stage 25 {2}EKS cluster tt-eks \(ACTIVE; its nodes and NAT gateway are extra\) {2}\[billed hourly, about \$0\.10 an hour\]/);
  assert.match(p, /stage 26 {2}CloudFront distribution E1/);
  assert.match(p, /stage 21 {2}IAM role tt-github-deploy {2}\[free\]/);
  assert.match(p, /tt-web-1 \(i-1, stopped\) {2}\[storage, billed monthly \(its disk\)\]/);
  // 0.016 + 0.0225 + 0.10 = 0.1385 an hour; 0.1385 * 720 = 99.72 a month
  assert.match(p, /3 of these cost money every hour\. About \$0\.14 an hour \(\$99\.72 a month\)/);
  assert.ok(p.indexOf("stage 25") < p.indexOf("stage 14"), "newest stage first");
  assert.equal(p.split("tt-web-1 (i-1").length - 1, 1, "a resource several stages name is listed once");
  assert.ok(!calls().some((c) => /^(delete|terminate|deregister|remove|update|modify|revoke|detach)/.test(c[1])), "leftovers never changes anything");
});

test("leftovers finds the storage lab, the IAM lab and the stage 20 stack, each once", async () => {
  fake([
    { match: ["efs", "describe-file-systems"], response: { FileSystems: [{ Name: "storage-lab-efs", FileSystemId: "fs-1" }, { Name: "payroll", FileSystemId: "fs-9" }] } },
    { match: ["s3api", "list-buckets"], response: { Buckets: [{ Name: "meera-storage-lab-48213" }, { Name: "payroll" }] } },
    { match: ["iam", "get-user"], response: { User: {} } },
    { match: ["iam", "get-group"], response: { Users: [] } },
    { match: ["cloudformation", "list-stacks"], response: { StackSummaries: [{ StackName: "tt-test-network", StackStatus: "CREATE_COMPLETE" }] } },
    ...empty,
  ]);
  assert.equal(await main(["leftovers"]), 1);
  const p = box.printed;
  assert.match(p, /stage 15 {2}EFS file system storage-lab-efs \(fs-1\) {2}\[storage, billed monthly\]/);
  assert.match(p, /stage 15 {2}bucket meera-storage-lab-48213 {2}\[storage, billed monthly\]/);
  assert.match(p, /stage 03 {2}IAM user karthik-demo {2}\[free\]/);
  assert.match(p, /stage 03 {2}IAM group tt-readonly {2}\[free\]/);
  assert.equal(p.split("tt-test-network").length - 1, 1);
  assert.ok(!p.includes("payroll"));
});

test("cleanup --all deletes the stage 20 stack once", async () => {
  fake([
    { match: ["cloudformation", "list-stacks"], times: 2, response: { StackSummaries: [{ StackName: "tt-test-network", StackStatus: "CREATE_COMPLETE" }] } },
    { match: ["cloudformation", "delete-stack"], text: "" },
    { match: ["cloudformation", "wait"], text: "" },
    ...empty,
  ]);
  assert.equal(await main(["cleanup", "--all", "--yes"]), 0, box.printed);
  assert.equal(calls().filter((c) => c[1] === "delete-stack").length, 1);
});

test("cleanup --all deletes a launched lab and the stage 20 stack once each, newest stage first", async () => {
  const live = (...names) => ({ StackSummaries: names.map((StackName) => ({ StackName, StackStatus: "CREATE_COMPLETE" })) });
  fake([
    { match: ["cloudformation", "list-stacks"], times: 2, response: live("tt-s16-lab", "tt-test-network") },
    { match: ["cloudformation", "delete-stack"], text: "" },
    { match: ["cloudformation", "wait"], text: "" },
    ...empty,
  ]);
  assert.equal(await main(["cleanup", "--all", "--yes"]), 0, box.printed);
  const deleted = calls().filter((c) => c[1] === "delete-stack").map((c) => c[c.indexOf("--stack-name") + 1]);
  assert.deepEqual(deleted, ["tt-test-network", "tt-s16-lab"]);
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

test("leftovers estimates Auto Scaling and ECS from what is running, and leaves unknown sizes out of the total", async () => {
  fake([
    { match: ["autoscaling", "describe-auto-scaling-groups"], response: { AutoScalingGroups: [{ Instances: [{ InstanceType: "t3.micro" }, { InstanceType: "t3.micro" }] }] } },
    { match: ["ecs", "describe-services"], response: { services: [{ serviceName: "tt-api", status: "ACTIVE", runningCount: 2 }] } },
    { match: ["ec2", "describe-instances"], response: { Reservations: [{ Instances: [{ InstanceId: "i-9", InstanceType: "m7i.large", State: { Name: "running" }, Tags: [{ Key: "Name", Value: "tt-web-1" }] }] }] } },
    ...empty,
  ]);
  assert.equal(await main(["leftovers"]), 1);
  const p = box.printed;
  assert.match(p, /Auto Scaling group tt-web-asg \(2 servers\) {2}\[billed hourly, about \$0\.021 an hour\]/);
  assert.match(p, /ECS service tt-api \(2 tasks\) {2}\[billed hourly, about \$0\.025 an hour\]/);
  assert.match(p, /tt-web-1 \(i-9, m7i\.large, running\) {2}\[billed hourly\]/);
  // 0.0208 + 0.0246 = 0.0454 an hour; the m7i.large has no estimate
  assert.match(p, /3 of these cost money every hour\. About \$0\.045 an hour \(\$32\.69 a month\) for the ones with an estimate/);
});
