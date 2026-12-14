// Tests for the stage 13, 21, 23, 26 and 27 checks. AWS and HTTP are faked; nothing leaves this machine.
import { test } from "node:test";
import assert from "node:assert/strict";

import { main } from "../cli.mjs";
import { statements, tooWide } from "../checks/common.mjs";
import { useLabSandbox, fake, http, results, tcp } from "./harness.mjs";

const box = useLabSandbox();
const doc = (...Statement) => ({ Version: "2012-10-17", Statement });
const inline = (role, policies) => [
  { match: ["iam", "list-role-policies"], contains: `--role-name ${role}`, response: { PolicyNames: Object.keys(policies) } },
  ...Object.entries(policies).map(([name, d]) => ({ match: ["iam", "get-role-policy"], contains: `--policy-name ${name}`, response: { PolicyDocument: d } })),
];
const groups = (map) => [
  { match: ["ec2", "describe-security-groups"], contains: "--group-ids", response: { SecurityGroups: Object.entries({ "sg-task": "tt-api-task-sg", "sg-alb": "tt-alb-sg", "sg-web": "tt-web-sg" }).map(([GroupId, GroupName]) => ({ GroupId, GroupName })) } },
  { match: ["ec2", "describe-vpcs"], response: { Vpcs: [{ VpcId: "vpc-1" }] } },
  ...Object.entries(map).map(([name, sg]) => ({ match: ["ec2", "describe-security-groups"], contains: `Values=${name}`, response: { SecurityGroups: sg ? [sg] : [] } })),
];

test("policy helpers read URL-encoded documents and spot wildcards", () => {
  const s = statements(encodeURIComponent(JSON.stringify(doc({ Effect: "Allow", Action: "ecs:*", Resource: "*" }, { Effect: "Allow", Action: ["iam:PassRole"], Resource: "*" }))));
  assert.deepEqual(tooWide(s), ["ecs:* is allowed", "iam:PassRole on every role"]);
  assert.deepEqual(tooWide(statements(doc({ Effect: "Allow", Action: "iam:PassRole", Resource: "arn:aws:iam::1:role/tt-ecs-execution-role" }))), []);
});

// ---- stage 13 ---------------------------------------------------------------

const IP = "198.51.100.30";
function stage13({ type = "SecureString", resource = "arn:aws:ssm:eu-west-1:111122223333:parameter/tt/prod/*", storage = "postgres" } = {}) {
  http({ [`http://${IP}/api/info`]: { ok: true, status: 200, body: JSON.stringify({ storage }) } });
  return [
    { match: ["ssm", "describe-parameters"], response: { Parameters: [{ Name: "/tt/prod/database-url", Type: type, Version: 1 }] } },
    ...inline("tt-ec2-ssm-role", { "tt-read-prod-config": doc({ Effect: "Allow", Action: "ssm:GetParameter", Resource: resource }, { Effect: "Allow", Action: "kms:Decrypt", Resource: "*" }) }),
    { match: ["ec2", "describe-instances"], response: { Reservations: [{ Instances: [{ InstanceId: "i-1", State: { Name: "running" }, PublicIpAddress: IP }] }] } },
  ];
}

test("stage 13: an encrypted parameter read by a scoped role passes", async () => {
  fake(stage13());
  assert.equal(await main(["verify", "13"]), 0, box.printed);
});

test("stage 13: a plain String, a role that reads every parameter and memory storage fail", async () => {
  fake(stage13({ type: "String", resource: "*", storage: "memory" }));
  assert.equal(await main(["verify", "13"]), 1);
  const r = results("13");
  assert.match(r["s13.parameter.secure"].detail, /plain text/);
  assert.match(r["s13.role.scoped"].detail, /parameters at \*/);
  assert.match(r["s13.http.storage"].detail, /storage is memory/);
});

// ---- stage 21 ---------------------------------------------------------------

const GH = "arn:aws:iam::111122223333:oidc-provider/token.actions.githubusercontent.com";
const trust = (sub) => doc({ Effect: "Allow", Principal: { Federated: GH }, Action: "sts:AssumeRoleWithWebIdentity", Condition: { StringEquals: { "token.actions.githubusercontent.com:aud": "sts.amazonaws.com" }, ...(sub ? { StringLike: { "token.actions.githubusercontent.com:sub": sub } } : {}) } });
function stage21({ dg = {}, sub = "repo:learner/AWSCourseCode:ref:refs/heads/main", succeeded = 2 } = {}) {
  return [
    { match: ["deploy", "get-deployment-group"], response: { deploymentGroupInfo: { autoScalingGroups: [{ name: "tt-web-asg" }], deploymentConfigName: "CodeDeployDefault.OneAtATime", autoRollbackConfiguration: { enabled: true, events: ["DEPLOYMENT_FAILURE"] }, ...dg } } },
    { match: ["deploy", "list-deployments"], response: { deployments: Array.from({ length: succeeded }, (_, i) => `d-${i}`) } },
    { match: ["iam", "list-open-id-connect-providers"], response: { OpenIDConnectProviderList: [{ Arn: GH }] } },
    { match: ["iam", "get-role"], response: { Role: { RoleName: "tt-github-deploy", AssumeRolePolicyDocument: encodeURIComponent(JSON.stringify(trust(sub))) } } },
  ];
}

test("stage 21: CodeDeploy with rollback and a main-branch-only OIDC role pass", async () => {
  fake(stage21());
  assert.equal(await main(["verify", "21"]), 0, box.printed);
});

test("stage 21: all-at-once, no rollback and a trust open to every branch fail", async () => {
  fake(stage21({ dg: { deploymentConfigName: "CodeDeployDefault.AllAtOnce", autoRollbackConfiguration: { enabled: false } }, sub: "repo:learner/*", succeeded: 0 }));
  assert.equal(await main(["verify", "21"]), 1);
  const r = results("21");
  assert.equal(r["s21.dg.found"].status, "FAIL");
  assert.equal(r["s21.dg.rollback"].status, "FAIL");
  assert.equal(r["s21.deploy.succeeded"].status, "FAIL");
  assert.match(r["s21.role.trust"].detail, /repo:learner\/\* is wider/);
});

test("stage 21: a trust with no sub condition is called out", async () => {
  fake(stage21({ sub: null }));
  assert.equal(await main(["verify", "21"]), 1);
  assert.match(results("21")["s21.role.trust"].detail, /any GitHub repository in the world/);
});

// ---- stage 23 ---------------------------------------------------------------

const SVC = {
  serviceName: "tt-api", status: "ACTIVE", launchType: "FARGATE", desiredCount: 2, runningCount: 2, taskDefinition: "arn:aws:ecs:eu-west-1:111122223333:task-definition/tt-api:7",
  deploymentConfiguration: { deploymentCircuitBreaker: { enable: true, rollback: true } },
  networkConfiguration: { awsvpcConfiguration: { securityGroups: ["sg-task"] } },
};
function stage23({ svc = SVC, env = [{ name: "PORT", value: "3000" }], taskRules = [tcp(3000, "sg-alb")], asg = { DesiredCapacity: 0, Instances: [] } } = {}) {
  return [
    { match: ["ecs", "describe-services"], response: { services: svc ? [svc] : [] } },
    { match: ["ecs", "describe-task-definition"], response: { taskDefinition: { containerDefinitions: [{ name: "api", environment: env, secrets: [{ name: "DATABASE_URL", valueFrom: "arn:aws:ssm:eu-west-1:111122223333:parameter/tt/prod/database-url" }] }] } } },
    { match: ["elbv2", "describe-target-groups"], response: { TargetGroups: [{ TargetGroupArn: "arn:tg-api", TargetType: "ip" }] } },
    { match: ["elbv2", "describe-target-health"], response: { TargetHealthDescriptions: [{ Target: { Id: "10.0.1.5" }, TargetHealth: { State: "healthy" } }, { Target: { Id: "10.0.2.7" }, TargetHealth: { State: "healthy" } }] } },
    { match: ["autoscaling", "describe-auto-scaling-groups"], response: { AutoScalingGroups: asg ? [asg] : [] } },
    ...groups({ "tt-api-task-sg": { GroupId: "sg-task", IpPermissions: taskRules }, "tt-alb-sg": { GroupId: "sg-alb", IpPermissions: [tcp(80)] } }),
  ];
}

test("stage 23: a safe Fargate service with the servers retired passes", async () => {
  fake(stage23());
  assert.equal(await main(["verify", "23"]), 0, box.printed);
});

test("stage 23: no circuit breaker, a plain-text password, an open task port and leftover servers fail", async () => {
  fake(stage23({
    svc: { ...SVC, runningCount: 1, deploymentConfiguration: {} },
    env: [{ name: "DB_PASSWORD", value: "hunter2" }],
    taskRules: [tcp(3000, "sg-alb"), tcp(3000)],
    asg: { DesiredCapacity: 2, Instances: [{}, {}] },
  }));
  assert.equal(await main(["verify", "23"]), 1);
  const r = results("23");
  assert.match(r["s23.service.running"].detail, /1 of 2/);
  assert.equal(r["s23.service.circuit-breaker"].status, "FAIL");
  assert.match(r["s23.taskdef.secrets"].detail, /^DB_PASSWORD is a plain environment variable/);
  assert.doesNotMatch(r["s23.taskdef.secrets"].detail, /hunter2/, "never print the value");
  assert.match(r["s23.service.network"].detail, /0\.0\.0\.0\/0/);
  assert.match(r["s23.servers.retired"].detail, /still runs 2/);
});

// ---- stage 26 ---------------------------------------------------------------

const ALB_DNS = "tt-alb-1.eu-west-1.elb.amazonaws.com";
const DIST = {
  Id: "E123", DomainName: "d111.cloudfront.net", Status: "Deployed", Comment: "",
  Origins: { Items: [
    { Id: "s3", DomainName: "tt-frontend-111122223333.s3.eu-west-1.amazonaws.com", OriginAccessControlId: "oac-1" },
    { Id: "alb", DomainName: ALB_DNS },
  ] },
  DefaultCacheBehavior: { TargetOriginId: "s3", ViewerProtocolPolicy: "redirect-to-https" },
  CacheBehaviors: { Items: [{ PathPattern: "/api/*", TargetOriginId: "alb", ViewerProtocolPolicy: "redirect-to-https", CachePolicyId: "4135ea2d-6df8-44a3-9df3-4b5a84be39ad" }] },
};
const pl = { IpProtocol: "tcp", FromPort: 80, ToPort: 80, IpRanges: [], Ipv6Ranges: [], UserIdGroupPairs: [], PrefixListIds: [{ PrefixListId: "pl-3b927c52" }] };
function stage26({ dist = DIST, albRules = [pl], block = true } = {}) {
  return [
    { match: ["elbv2", "describe-load-balancers"], response: { LoadBalancers: [{ DNSName: ALB_DNS, LoadBalancerArn: "arn:alb" }] } },
    { match: ["cloudfront", "list-distributions"], response: { DistributionList: { Items: [dist] } } },
    { match: ["s3api", "get-public-access-block"], response: { PublicAccessBlockConfiguration: { BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: block, RestrictPublicBuckets: block } } },
    ...groups({ "tt-alb-sg": { GroupId: "sg-alb", IpPermissions: albRules } }),
  ];
}
const siteUp = {
  "https://d111.cloudfront.net/": { ok: true, status: 200, body: '<div id="root"></div>' },
  "https://d111.cloudfront.net/api/health": { ok: true, status: 200, body: '{"status":"ok"}' },
};

test("stage 26: CloudFront over a private bucket and a closed ALB passes", async () => {
  fake(stage26());
  http(siteUp);
  assert.equal(await main(["verify", "26"]), 0, box.printed);
});

test("stage 26: HTTP allowed, a cached API, a public bucket and an open ALB fail", async () => {
  fake(stage26({
    dist: { ...DIST, DefaultCacheBehavior: { ...DIST.DefaultCacheBehavior, ViewerProtocolPolicy: "allow-all" }, CacheBehaviors: { Items: [{ ...DIST.CacheBehaviors.Items[0], CachePolicyId: "658327ea-f89d-4fab-a63d-7e88639e58f6" }] } },
    albRules: [tcp(80)],
    block: false,
  }));
  http(siteUp);
  assert.equal(await main(["verify", "26"]), 1);
  const r = results("26");
  assert.match(r["s26.cdn.https"].detail, /Default \(\*\)/);
  assert.match(r["s26.cdn.api-uncached"].detail, /another user's tasks/);
  assert.equal(r["s26.bucket.private"].status, "FAIL");
  assert.match(r["s26.alb.cloudfront-only"].detail, /skips CloudFront/);
});

// ---- stage 27 ---------------------------------------------------------------

function stage27({ deployDoc, attached = [], detectors = ["d-1"], findings = [] } = {}) {
  return [
    { match: ["iam", "get-role"], response: { Role: {} } },
    ...inline("tt-github-deploy", { "tt-deploy-access": deployDoc ?? doc({ Effect: "Allow", Action: ["ecs:UpdateService", "ecs:DescribeServices"], Resource: "arn:aws:ecs:eu-west-1:111122223333:service/tt-cluster/tt-api" }, { Effect: "Allow", Action: "iam:PassRole", Resource: "arn:aws:iam::111122223333:role/tt-ecs-execution-role" }) }),
    ...inline("tt-ecs-execution-role", {}),
    { match: ["iam", "list-attached-role-policies"], contains: "tt-github-deploy", response: { AttachedPolicies: attached } },
    { match: ["iam", "list-attached-role-policies"], response: { AttachedPolicies: [{ PolicyName: "AmazonECSTaskExecutionRolePolicy" }] } },
    { match: ["guardduty", "list-detectors"], response: { DetectorIds: detectors } },
    { match: ["guardduty", "get-detector"], response: { Status: "ENABLED" } },
    { match: ["events", "describe-rule"], response: { State: "ENABLED", EventPattern: '{"source":["aws.guardduty"],"detail":{"severity":[{"numeric":[">=",7]}]}}' } },
    { match: ["events", "list-targets-by-rule"], response: { Targets: [{ Arn: "arn:aws:sns:eu-west-1:111122223333:tt-alerts" }] } },
    { match: ["accessanalyzer", "list-analyzers"], response: { analyzers: [{ name: "tt-external", arn: "arn:analyzer", status: "ACTIVE" }] } },
    { match: ["accessanalyzer", "list-findings"], response: { findings } },
  ];
}

test("stage 27: tight roles, routed findings and a clean analyzer pass", async () => {
  fake(stage27());
  assert.equal(await main(["verify", "27"]), 0, box.printed);
});

test("stage 27: wildcards, an admin policy and an unexplained finding fail; GuardDuty off only warns", async () => {
  fake(stage27({
    deployDoc: doc({ Effect: "Allow", Action: "ecs:*", Resource: "*" }, { Effect: "Allow", Action: "iam:PassRole", Resource: "*" }),
    attached: [{ PolicyName: "AdministratorAccess" }],
    detectors: [],
    findings: [{ resource: "arn:aws:s3:::tt-trail-logs" }],
  }));
  assert.equal(await main(["verify", "27"]), 1);
  const r = results("27");
  assert.match(r["s27.role.github-deploy"].detail, /ecs:\* is allowed.*PassRole on every role.*AdministratorAccess/);
  assert.equal(r["s27.role.ecs-execution-role"].status, "PASS");
  assert.equal(r["s27.guardduty.on"].status, "WARN");
  assert.match(r["s27.analyzer.clean"].detail, /tt-trail-logs/);
});
