// Tests for lab cleanup on stages 21–27. AWS is faked; nothing is deleted anywhere.
import { test } from "node:test";
import assert from "node:assert/strict";

import { main } from "../cli.mjs";
import { useLabSandbox, fake, calls } from "./harness.mjs";

const box = useLabSandbox();
process.env.LAB_POLL_MS = "0";
const ACCOUNT = "111122223333";
const ops = () => calls().map((c) => `${c[0]} ${c[1]}`);
const changes = () => ops().filter((o) => /delete|remove|deregister|update-service|update-distribution|modify-listener|revoke|detach|wait/.test(o));
const base = [
  { match: ["cloudformation", "list-stacks"], response: { StackSummaries: [] } },
  { match: ["resourcegroupstaggingapi", "get-resources"], response: { ResourceTagMappingList: [] } },
  { match: ["sts", "get-caller-identity"], response: { Account: ACCOUNT } },
];

test("cleanup 21: application, roles (policies first), the versioned bucket emptied in rounds, the image; the identity provider stays", async () => {
  fake([
    ...base,
    { match: ["deploy", "get-application"], response: { application: { applicationName: "tt-web" } } },
    { match: ["iam", "get-role"], response: { Role: {} } },
    { match: ["iam", "list-role-policies"], contains: "tt-github-deploy", response: { PolicyNames: ["tt-deploy-access"] } },
    { match: ["iam", "list-role-policies"], response: { PolicyNames: [] } },
    { match: ["iam", "list-attached-role-policies"], contains: "tt-codedeploy-role", response: { AttachedPolicies: [{ PolicyArn: "arn:aws:iam::aws:policy/service-role/AWSCodeDeployRole" }] } },
    { match: ["iam", "list-attached-role-policies"], response: { AttachedPolicies: [] } },
    { match: ["s3api", "head-bucket"], response: {} },
    { match: ["s3api", "list-object-versions"], times: 2, response: { Versions: [{ Key: "releases/a.zip", VersionId: "v1" }], DeleteMarkers: [{ Key: "releases/b.zip", VersionId: "m1" }] } },
    { match: ["s3api", "list-object-versions"], response: {} },
    { match: ["ec2", "describe-images"], response: { Images: [] } },
    { match: ["deploy"], text: "" },
    { match: ["iam"], text: "" },
    { match: ["s3api"], text: "" },
  ]);
  assert.equal(await main(["cleanup", "21", "--yes"]), 0, box.printed);
  assert.deepEqual(changes(), [
    "deploy delete-application",
    "iam delete-role-policy", "iam delete-role",
    "iam detach-role-policy", "iam delete-role",
    "s3api delete-objects", "s3api delete-objects", "s3api delete-bucket",
  ]);
  const del = calls().find((c) => c[1] === "delete-objects");
  assert.equal(del[3], `tt-artifacts-${ACCOUNT}`, "the account ID fills the bucket name");
  assert.deepEqual(JSON.parse(del[5]).Objects, [{ Key: "releases/a.zip", VersionId: "v1" }, { Key: "releases/b.zip", VersionId: "m1" }], "versions and delete markers");
  assert.ok(!ops().some((o) => /open-id-connect/.test(o)), "the GitHub identity provider is never touched");
  assert.match(box.printed, /disable the deploy workflow/);
});

test("cleanup 23: service to 0, deleted and waited for, cluster, logs, listener back to tt-web-tg, target group, then the task group", async () => {
  fake([
    ...base,
    { match: ["ecs", "describe-services"], response: { services: [{ serviceName: "tt-api", status: "ACTIVE" }] } },
    { match: ["ecs", "describe-clusters"], response: { clusters: [{ status: "ACTIVE" }] } },
    { match: ["logs", "describe-log-groups"], response: { logGroups: [{ logGroupName: "/ecs/tt-api" }] } },
    { match: ["elbv2", "describe-target-groups"], contains: "tt-api-tg", response: { TargetGroups: [{ TargetGroupArn: "arn:tg-api", LoadBalancerArns: ["arn:alb"] }] } },
    { match: ["elbv2", "describe-target-groups"], contains: "tt-web-tg", response: { TargetGroups: [{ TargetGroupArn: "arn:tg-web" }] } },
    { match: ["elbv2", "describe-listeners"], response: { Listeners: [{ ListenerArn: "arn:l80", Port: 80 }] } },
    { match: ["elbv2", "describe-rules"], response: { Rules: [
      { RuleArn: "arn:r1", IsDefault: false, Actions: [{ Type: "forward", ForwardConfig: { TargetGroups: [{ TargetGroupArn: "arn:tg-api", Weight: 90 }, { TargetGroupArn: "arn:tg-web", Weight: 10 }] } }] },
      { RuleArn: "arn:default", IsDefault: true, Actions: [{ Type: "forward", TargetGroupArn: "arn:tg-api" }] },
    ] } },
    { match: ["ec2", "describe-vpcs"], response: { Vpcs: [{ VpcId: "vpc-1" }] } },
    { match: ["ec2", "describe-security-groups"], contains: "group-name", response: { SecurityGroups: [{ GroupId: "sg-task" }] } },
    { match: ["ec2", "describe-security-groups"], response: { SecurityGroups: [{ GroupId: "sg-db", GroupName: "tt-db-sg", IpPermissions: [{ IpProtocol: "tcp", FromPort: 5432, ToPort: 5432, UserIdGroupPairs: [{ GroupId: "sg-task" }] }] }] } },
    { match: ["ecs"], response: {} },
    { match: ["logs"], text: "" },
    { match: ["elbv2"], response: {} },
    { match: ["ec2"], text: "" },
  ]);
  assert.equal(await main(["cleanup", "23", "--yes"]), 0, box.printed);
  assert.deepEqual(changes(), [
    "ecs update-service", "ecs delete-service", "ecs wait", "ecs delete-cluster", "logs delete-log-group",
    "elbv2 delete-rule", "elbv2 modify-listener", "elbv2 delete-target-group",
    "ec2 revoke-security-group-ingress", "ec2 delete-security-group",
  ]);
  assert.ok(calls().find((c) => c[1] === "update-service").includes("0"), "scaled to 0 first");
  assert.equal(JSON.parse(calls().find((c) => c[1] === "modify-listener")[5])[0].TargetGroupArn, "arn:tg-web");
});

test("cleanup 26: disable, wait, delete the distribution with fresh ETags, then WAF in us-east-1 and the bucket", async () => {
  fake([
    ...base,
    { match: ["cloudfront", "list-distributions"], response: { DistributionList: { Items: [
      { Id: "E1", Origins: { Items: [{ DomainName: `tt-frontend-${ACCOUNT}.s3.eu-west-1.amazonaws.com` }] } },
      { Id: "E9", Origins: { Items: [{ DomainName: "someone-else.example.com" }] } },
    ] } } },
    { match: ["cloudfront", "get-distribution-config"], times: 1, response: { ETag: "ETAG1", DistributionConfig: { Enabled: true, Comment: "tt" } } },
    { match: ["cloudfront", "get-distribution-config"], response: { ETag: "ETAG2", DistributionConfig: { Enabled: false, Comment: "tt" } } },
    { match: ["wafv2", "list-web-acls"], response: { WebACLs: [{ Name: "tt-web-acl", Id: "acl-1", LockToken: "lock-1" }, { Name: "other", Id: "acl-2", LockToken: "x" }] } },
    { match: ["s3api", "head-bucket"], response: {} },
    { match: ["s3api", "list-object-versions"], response: {} },
    { match: ["cloudfront"], response: {} },
    { match: ["wafv2"], text: "" },
    { match: ["s3api"], text: "" },
  ]);
  assert.equal(await main(["cleanup", "26", "--yes"]), 0, box.printed);
  assert.deepEqual(changes(), ["cloudfront update-distribution", "cloudfront wait", "cloudfront delete-distribution", "wafv2 delete-web-acl", "s3api delete-bucket"]);
  const upd = calls().find((c) => c[1] === "update-distribution");
  assert.ok(upd.includes("E1") && upd.includes("ETAG1"));
  assert.equal(JSON.parse(upd[upd.indexOf("--distribution-config") + 1]).Enabled, false);
  assert.ok(calls().find((c) => c[1] === "delete-distribution").includes("ETAG2"), "delete uses the ETag after disabling");
  assert.ok(!calls().some((c) => c.includes("E9")), "other distributions are not touched");
  const waf = calls().find((c) => c[1] === "delete-web-acl");
  assert.ok(waf.includes("us-east-1") && waf.includes("lock-1") && waf.includes("tt-web-acl"));
  assert.match(box.printed, /domain stays registered/);
});

test("cleanup 27 deletes the alert rule and leaves GuardDuty and Security Hub to the learner", async () => {
  fake([
    ...base,
    { match: ["events", "describe-rule"], response: { Name: "tt-guardduty-high" } },
    { match: ["events", "list-targets-by-rule"], response: { Targets: [{ Id: "alerts" }] } },
    { match: ["events"], text: "" },
  ]);
  assert.equal(await main(["cleanup", "27", "--yes"]), 0, box.printed);
  assert.deepEqual(changes(), ["events remove-targets", "events delete-rule"]);
  assert.ok(!ops().some((o) => /guardduty|securityhub|accessanalyzer/.test(o)), "security services are never switched off");
  assert.match(box.printed, /turning off a security service is your decision/);
});

test("cleanup 22 deletes the ECR repository with its images", async () => {
  fake([...base, { match: ["ecr", "describe-repositories"], response: { repositories: [{}] } }, { match: ["ecr"], response: {} }]);
  assert.equal(await main(["cleanup", "22", "--yes"]), 0, box.printed);
  assert.ok(calls().find((c) => c[1] === "delete-repository").includes("--force"));
});
