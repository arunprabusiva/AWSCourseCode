// lab launch / lab end: the ready-made starting point of a stage, with a fake AWS CLI.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { main } from "../cli.mjs";
import { loadState, REPO_ROOT } from "../state.mjs";
import { useLabSandbox, fake, calls, tcp } from "./harness.mjs";

const box = useLabSandbox();

const missing = (code) => ({ error: "not there", code });
const stack = (StackStatus, Outputs = []) => ({ Stacks: [{ StackName: "tt-s16-lab", StackStatus, Outputs }] });
const noStack = { match: ["cloudformation", "describe-stacks"], error: "Stack with id tt-s16-lab does not exist", code: "ValidationError" };
const budget = { match: ["budgets", "describe-budgets"], response: { Budgets: [{ BudgetName: "b" }] } };
const noStacks = { match: ["cloudformation", "list-stacks"], response: { StackSummaries: [] } };
const noServer = { match: ["ec2", "describe-instances"], response: { Reservations: [] } };
const server = { match: ["ec2", "describe-instances"], response: { Reservations: [{ Instances: [{ InstanceId: "i-1", State: { Name: "stopped" } }] }] } };
const noDb = { match: ["rds", "describe-db-instances"], ...missing("DBInstanceNotFound") };
const db = { match: ["rds", "describe-db-instances"], response: { DBInstances: [{ DBInstanceStatus: "available" }] } };
const noVpc = { match: ["ec2", "describe-vpcs"], response: { Vpcs: [] } };
const vpc = { match: ["ec2", "describe-vpcs"], response: { Vpcs: [{ VpcId: "vpc-1", Tags: [{ Key: "Name", Value: "tt-vpc" }] }] } };
const subnets = (...names) => ({ match: ["ec2", "describe-subnets"], response: { Subnets: names.map((n) => ({ SubnetId: `subnet-${n}`, Tags: [{ Key: "Name", Value: n }] })) } });
const FOUR = ["tt-public-a", "tt-public-b", "tt-private-a", "tt-private-b"];
const groups = (dbRules) => [
  { match: ["ec2", "describe-security-groups"], contains: "Values=tt-web-sg", response: { SecurityGroups: [{ GroupId: "sg-web", IpPermissions: [tcp(80)] }] } },
  { match: ["ec2", "describe-security-groups"], contains: "Values=tt-db-sg", response: { SecurityGroups: [{ GroupId: "sg-db", IpPermissions: dbRules }] } },
];
const noRole = [{ match: ["iam", "get-role"], ...missing("NoSuchEntity") }, { match: ["iam", "get-instance-profile"], ...missing("NoSuchEntity") }];
const role = [{ match: ["iam", "get-role"], response: { Role: {} } }, { match: ["iam", "get-instance-profile"], response: { InstanceProfile: {} } }];
const deploy = { match: ["cloudformation", "deploy"], text: "" };
const firstNoStack = { ...noStack, times: 1 };
const running = { match: ["cloudformation", "describe-stacks"], response: stack("CREATE_COMPLETE", [{ OutputKey: "AppUrl", OutputValue: "http://198.51.100.7" }]) };

const deployed = () => calls().find((c) => c[1] === "deploy");
const changes = () => calls().filter((c) => /^(deploy|create|delete|terminate|deregister|revoke|put|authorize)/.test(c[1]));

test("launch on an empty account builds the network, the role, the database and the server", async () => {
  fake([budget, noStacks, firstNoStack, noServer, noDb, noVpc, ...noRole, deploy, running]);
  assert.equal(await main(["launch", "16", "--yes"]), 0);
  const c = deployed();
  assert.ok(c.includes("tt-s16-lab"));
  assert.ok(c.includes("CAPABILITY_NAMED_IAM"));
  assert.ok(c.includes("Project=ThendralTasks"));
  assert.ok(c.includes("CreateRole=true"));
  assert.ok(!c.some((a) => a.startsWith("VpcId=")));
  assert.match(box.printed, /creates tt-vpc/);
  assert.match(box.printed, /http:\/\/198\.51\.100\.7/);
  assert.match(box.printed, /lab end 16/);
  assert.ok(loadState().stages["16"].launchedAt);
});

test("launch reuses the learner's own network and role, and opens the database only if needed", async () => {
  fake([budget, noStacks, firstNoStack, noServer, noDb, vpc, subnets(...FOUR), ...groups([]), ...role, deploy, running]);
  assert.equal(await main(["launch", "16", "--yes"]), 0);
  for (const p of ["VpcId=vpc-1", "PublicSubnetAId=subnet-tt-public-a", "PrivateSubnetIds=subnet-tt-private-a,subnet-tt-private-b",
    "WebSecurityGroupId=sg-web", "DbSecurityGroupId=sg-db", "AddDbRule=true", "CreateRole=false", "CreateInstanceProfile=false"]) {
    assert.ok(deployed().includes(p), p);
  }
});

test("launch does not add a database rule that is already there", async () => {
  fake([budget, noStacks, firstNoStack, noServer, noDb, vpc, subnets(...FOUR), ...groups([tcp(5432, "sg-web")]), ...role, deploy, running]);
  assert.equal(await main(["launch", "16", "--yes"]), 0);
  assert.ok(deployed().includes("AddDbRule=false"));
});

test("launch refuses a half-built network and names what is missing", async () => {
  fake([budget, noStacks, noStack, noServer, noDb, vpc, subnets("tt-public-a", "tt-private-a", "tt-private-b"), ...groups([])]);
  assert.equal(await main(["launch", "16", "--yes"]), 4);
  assert.match(box.printed, /not tt-public-b/);
  assert.equal(changes().length, 0);
});

test("launch never touches a server and database the learner already has", async () => {
  fake([budget, noStacks, noStack, server, db]);
  assert.equal(await main(["launch", "16", "--yes"]), 0);
  assert.match(box.printed, /tt-web-1 \(stopped\) and tt-db \(available\)/);
  assert.equal(changes().length, 0);
});

test("launch refuses when only the server or only the database is left", async () => {
  fake([budget, noStacks, noStack, server, noDb]);
  assert.equal(await main(["launch", "16", "--yes"]), 4);
  assert.match(box.printed, /does not change or replace your own/);
  assert.equal(changes().length, 0);
});

test("launch needs a budget, and asks before it creates anything", async () => {
  fake([{ match: ["budgets", "describe-budgets"], response: { Budgets: [] } }]);
  assert.equal(await main(["launch", "16", "--yes"]), 4);
  assert.match(box.printed, /budget/i);
  fake([budget, noStacks, noStack, noServer, noDb, noVpc, ...noRole]);
  assert.equal(await main(["launch", "16"]), 4); // no terminal, no --yes
  assert.equal(changes().length, 0);
});

test("launch twice does not build twice", async () => {
  fake([budget, noStacks, running]);
  assert.equal(await main(["launch", "16", "--yes"]), 0);
  assert.match(box.printed, /already running/);
  assert.equal(changes().length, 0);
});

test("launch clears a failed first try, and refuses while a rollback is stuck", async () => {
  const failed = { match: ["cloudformation", "describe-stacks"], response: stack("ROLLBACK_COMPLETE"), times: 1 };
  fake([budget, noStacks, failed, noServer, noDb, noVpc, ...noRole, { match: ["cloudformation", "delete-stack"], text: "" }, { match: ["cloudformation", "wait"], text: "" }, deploy, running]);
  assert.equal(await main(["launch", "16", "--yes"]), 0);
  assert.deepEqual(changes().map((c) => c[1]), ["delete-stack", "deploy"]);
  fake([budget, noStacks, { match: ["cloudformation", "describe-stacks"], response: stack("ROLLBACK_FAILED") }]);
  assert.equal(await main(["launch", "16", "--yes"]), 4);
  assert.match(box.printed, /lab end 16 first/);
});

test("a launch that fails says why and how to clean up", async () => {
  fake([budget, noStacks, noStack, noServer, noDb, noVpc, ...noRole,
    { match: ["cloudformation", "deploy"], error: "Failed to create the stack", code: "Unknown" },
    { match: ["cloudformation", "describe-stack-events"], response: { StackEvents: [
      { LogicalResourceId: "WebServer1", ResourceStatus: "CREATE_FAILED", ResourceStatusReason: "Resource creation cancelled" },
      { LogicalResourceId: "Database", ResourceStatus: "CREATE_FAILED", ResourceStatusReason: "quota reached" },
    ] } }]);
  assert.equal(await main(["launch", "16", "--yes"]), 3);
  assert.match(box.printed, /Database: quota reached/);
  assert.match(box.printed, /lab end 16/);
});

test("launch on a stage without a starting point lists the ones that have it", async () => {
  fake([]);
  assert.equal(await main(["launch", "8", "--yes"]), 2);
  assert.match(box.printed, /These stages do: .*16/);
});

// ------------------------------------------------------------ end

const noAsg = [
  { match: ["autoscaling", "describe-auto-scaling-groups"], response: { AutoScalingGroups: [] } },
  { match: ["ec2", "describe-launch-templates"], response: { LaunchTemplates: [] } },
];
const nothingBuilt = [
  { match: ["elbv2", "describe-load-balancers"], ...missing("LoadBalancerNotFound") },
  { match: ["elbv2", "describe-target-groups"], ...missing("TargetGroupNotFound") },
  { match: ["ec2", "describe-images"], response: { Images: [] } },
  noServer,
];
// Nothing else of the course is left: every finder that `lab end` runs at the finish answers "none".
const emptyAccount = [
  noDb, noVpc,
  { match: ["ec2", "describe-volumes"], response: { Volumes: [] } },
  { match: ["ec2", "describe-snapshots"], response: { Snapshots: [] } },
  { match: ["rds"], response: {} },
  { match: ["sts", "get-caller-identity"], response: { Account: "111122223333", Arn: "arn:aws:iam::111122223333:user/x" } },
  { match: ["s3api", "head-bucket"], ...missing("404") },
  { match: ["deploy", "get-application"], ...missing("ApplicationDoesNotExistException") },
  ...noRole,
  { match: ["ecs", "describe-services"], ...missing("ClusterNotFoundException") },
  { match: ["ecs", "describe-clusters"], response: { clusters: [] } },
  { match: ["logs"], response: {} },
  { match: ["cloudwatch"], response: {} },
  { match: ["cloudtrail"], response: {} },
  { match: ["sns"], response: {} },
  { match: ["events", "describe-rule"], ...missing("ResourceNotFoundException") },
  { match: ["ecr", "describe-repositories"], ...missing("RepositoryNotFoundException") },
  { match: ["cloudfront", "list-distributions"], response: {} },
  { match: ["wafv2", "list-web-acls"], response: {} },
  { match: ["eks", "describe-cluster"], ...missing("ResourceNotFoundException") },
  { match: ["iam", "get-user"], ...missing("NoSuchEntity") },
  { match: ["iam", "get-group"], ...missing("NoSuchEntity") },
  { match: ["efs", "describe-file-systems"], response: { FileSystems: [] } },
  { match: ["s3api", "list-buckets"], response: { Buckets: [] } },
];
const deletes = [{ match: ["cloudformation", "delete-stack"], text: "" }, { match: ["cloudformation", "wait"], text: "" }];

test("end deletes the learner's part first, then the starting point", async () => {
  fake([running, ...noAsg,
    { match: ["elbv2", "describe-load-balancers"], response: { LoadBalancers: [{ LoadBalancerArn: "arn:alb", LoadBalancerName: "tt-alb" }] }, times: 1 },
    { match: ["elbv2", "delete-load-balancer"], text: "" },
    { match: ["elbv2", "wait"], text: "" },
    ...nothingBuilt, ...deletes, ...emptyAccount]);
  assert.equal(await main(["end", "16", "--yes"]), 0, box.printed);
  const order = changes().map((c) => c[1]);
  assert.equal(order[0], "delete-load-balancer");
  assert.equal(order.at(-1), "delete-stack");
  assert.match(box.printed, /No course resource that bills by the hour is left/);
});

test("end still succeeds when the last look around fails", async () => {
  fake([running, ...noAsg, ...nothingBuilt, noVpc, ...deletes]); // no rules for the survey's other calls
  assert.equal(await main(["end", "16", "--yes"]), 0, box.printed);
  assert.match(box.printed, /did not finish, so run: lab leftovers/);
});

test("end stops if stage 17 still uses the lab", async () => {
  fake([running, { match: ["autoscaling", "describe-auto-scaling-groups"], response: { AutoScalingGroups: [{ AutoScalingGroupName: "tt-web-asg", Instances: [] }] } }, ...noAsg]);
  assert.equal(await main(["end", "16", "--yes"]), 4);
  assert.match(box.printed, /lab cleanup 17/);
  assert.equal(changes().length, 0);
});

test("end says so when the stack could not be deleted, and that it still costs money", async () => {
  fake([running, ...noAsg, ...nothingBuilt,
    { match: ["cloudformation", "delete-stack"], text: "" },
    { match: ["cloudformation", "wait"], error: "Waiter StackDeleteComplete failed", code: "Unknown" },
    { match: ["cloudformation", "describe-stack-events"], response: { StackEvents: [{ LogicalResourceId: "PublicSubnetB", ResourceStatus: "DELETE_FAILED", ResourceStatusReason: "has dependencies" }] } },
    ...emptyAccount]);
  assert.equal(await main(["end", "16", "--yes"]), 1);
  assert.match(box.printed, /PublicSubnetB: has dependencies/);
  assert.match(box.printed, /still cost money/);
});

test("end without a launched lab deletes nothing", async () => {
  fake([noStack]);
  assert.equal(await main(["end", "16", "--yes"]), 0);
  assert.equal(changes().length, 0);
});

// ------------------------------------------------------------ the template

test("the template keeps its promises: throwaway database, private, no SSH, pinned release", () => {
  const text = fs.readFileSync(path.join(REPO_ROOT, "labs", "16-load-balancer", "launch", "start.yaml"), "utf8");
  assert.match(text, /DeletionPolicy: Delete/);
  assert.match(text, /PubliclyAccessible: false/);
  assert.match(text, /HttpTokens: required/);
  assert.doesNotMatch(text, /FromPort: 22\b/);
  assert.match(text, /SHA=[0-9a-f]{64}/);
});
