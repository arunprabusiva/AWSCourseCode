// Read-only finders for `lab leftovers`: for every clean-up step type, list what still exists by
// name, with how it is billed. Many course resources carry no Project tag (an ALB, an RDS database,
// a CloudFront distribution made in the console), so the tag search alone can miss them.
import { orNull } from "./checks/common.mjs";

export const HOURLY = "billed hourly";
export const STORAGE = "storage, billed monthly";
export const SMALL = "small monthly charge";
export const FREE = "free";

const item = (what, billing, perHour) => ({ what, billing, ...(perHour ? { perHour } : {}) });

// Rough us-east-1 On-Demand prices in USD per hour (December 2026), for an order of magnitude only:
// Regions differ, and data transfer, storage, LCUs and public IPv4 addresses are extra.
export const PRICES = {
  ec2: { "t2.micro": 0.0116, "t3.micro": 0.0104, "t3.small": 0.0208, "t4g.micro": 0.0084, "t4g.small": 0.0168 },
  rds: { "db.t3.micro": 0.017, "db.t4g.micro": 0.016, "db.t3.small": 0.034, "db.t4g.small": 0.032 },
  alb: 0.0225,
  fargateTask: 0.0123, // 0.25 vCPU and 0.5 GB, the size the course uses
  eksCluster: 0.10,
};
const ec2Price = (type) => PRICES.ec2[type];

async function account(aws) {
  return (await aws(["sts", "get-caller-identity"])).Account;
}

async function vpcIds(aws, name) {
  const out = await aws(["ec2", "describe-vpcs", "--filters", `Name=tag:Name,Values=${name}`]);
  return (out.Vpcs || []).filter((v) => !(v.Tags || []).some((t) => t.Key === "aws:cloudformation:stack-name")).map((v) => v.VpcId);
}

export const FINDERS = {
  async vpc(aws, s) {
    return (await vpcIds(aws, s.name)).map((id) => item(`VPC ${s.name} (${id})`, FREE));
  },
  async securityGroups(aws, s) {
    const found = [];
    for (const vpcId of await vpcIds(aws, s.vpc)) {
      for (const name of s.names) {
        const out = await aws(["ec2", "describe-security-groups", "--filters", `Name=vpc-id,Values=${vpcId}`, `Name=group-name,Values=${name}`]);
        for (const g of out.SecurityGroups || []) found.push(item(`security group ${name} (${g.GroupId})`, FREE));
      }
    }
    return found;
  },
  async instances(aws, s) {
    const out = await aws(["ec2", "describe-instances", "--filters", `Name=tag:Name,Values=${s.names.join(",")}`, "Name=instance-state-name,Values=pending,running,stopping,stopped"]);
    return (out.Reservations || []).flatMap((r) => r.Instances || []).map((i) => {
      const name = (i.Tags || []).find((t) => t.Key === "Name")?.Value || i.InstanceId;
      return i.State.Name === "stopped" ? item(`instance ${name} (${i.InstanceId}, stopped)`, `${STORAGE} (its disk)`) : item(`instance ${name} (${i.InstanceId}, ${i.InstanceType || "?"}, ${i.State.Name})`, HOURLY, ec2Price(i.InstanceType));
    });
  },
  async rds(aws, s) {
    const found = [];
    for (const name of s.names) {
      const out = await orNull(aws, ["rds", "describe-db-instances", "--db-instance-identifier", name], ["DBInstanceNotFound", "DBInstanceNotFoundFault"]);
      const db = out?.DBInstances?.[0];
      if (db) found.push(db.DBInstanceStatus === "stopped" ? item(`database ${name} (stopped)`, `${STORAGE} (it restarts by itself after 7 days)`) : item(`database ${name} (${db.DBInstanceStatus})`, HOURLY, (PRICES.rds[db.DBInstanceClass] || 0) * (db.MultiAZ ? 2 : 1) || undefined));
    }
    return found;
  },
  async loadBalancers(aws, s) {
    const found = [];
    for (const name of s.names) {
      const out = await orNull(aws, ["elbv2", "describe-load-balancers", "--names", name], ["LoadBalancerNotFound"]);
      if (out?.LoadBalancers?.length) found.push(item(`load balancer ${name}`, HOURLY, PRICES.alb));
    }
    for (const name of s.targetGroups || []) {
      const out = await orNull(aws, ["elbv2", "describe-target-groups", "--names", name], ["TargetGroupNotFound"]);
      if (out?.TargetGroups?.length) found.push(item(`target group ${name}`, FREE));
    }
    return found;
  },
  async targetGroups(aws, s) {
    return FINDERS.loadBalancers(aws, { names: [], targetGroups: s.names });
  },
  async autoScaling(aws, s) {
    const found = [];
    for (const name of s.groups) {
      const out = await aws(["autoscaling", "describe-auto-scaling-groups", "--auto-scaling-group-names", name]);
      const g = out.AutoScalingGroups?.[0];
      if (g) {
        const servers = g.Instances || [];
        const each = servers.map((i) => ec2Price(i.InstanceType));
        const cost = each.length && each.every(Boolean) ? each.reduce((a, b) => a + b, 0) : undefined;
        found.push(item(`Auto Scaling group ${name} (${servers.length} servers)`, servers.length ? HOURLY : FREE, cost));
      }
    }
    for (const name of s.launchTemplates || []) {
      const out = await orNull(aws, ["ec2", "describe-launch-templates", "--launch-template-names", name], ["InvalidLaunchTemplateName.NotFoundException"]);
      if (out?.LaunchTemplates?.length) found.push(item(`launch template ${name}`, FREE));
    }
    return found;
  },
  async images(aws, s) {
    const out = await aws(["ec2", "describe-images", "--owners", "self", "--filters", `Name=name,Values=${s.names.join(",")}`]);
    return (out.Images || []).map((i) => item(`image ${i.Name} (${i.ImageId}) and its snapshot`, STORAGE));
  },
  async monitoring(aws, s) {
    const found = [];
    if (s.alarms?.length) {
      const out = await aws(["cloudwatch", "describe-alarms", "--alarm-names", ...s.alarms]);
      for (const a of out.MetricAlarms || []) found.push(item(`alarm ${a.AlarmName}`, SMALL));
    }
    for (const name of s.dashboards || []) {
      const out = await aws(["cloudwatch", "list-dashboards", "--dashboard-name-prefix", name]);
      if ((out.DashboardEntries || []).some((d) => d.DashboardName === name)) found.push(item(`dashboard ${name}`, SMALL));
    }
    for (const name of s.rules || []) {
      if (await orNull(aws, ["events", "describe-rule", "--name", name], ["ResourceNotFoundException"])) found.push(item(`EventBridge rule ${name}`, FREE));
    }
    for (const name of s.trails || []) {
      const out = await aws(["cloudtrail", "describe-trails", "--trail-name-list", name]);
      if ((out.trailList || []).length) found.push(item(`trail ${name}`, `${STORAGE} (its S3 logs)`));
    }
    if (s.topics?.length) {
      const out = await aws(["sns", "list-topics"]);
      for (const name of s.topics) if ((out.Topics || []).some((t) => t.TopicArn.endsWith(`:${name}`))) found.push(item(`SNS topic ${name}`, FREE));
    }
    return found;
  },
  async buckets(aws, s) {
    const id = await account(aws);
    const found = [];
    for (const raw of s.names) {
      const name = raw.replace("{accountId}", id);
      if (await orNull(aws, ["s3api", "head-bucket", "--bucket", name], ["404", "NoSuchBucket", "NotFound"])) found.push(item(`bucket ${name}`, STORAGE));
    }
    return found;
  },
  async codeDeploy(aws, s) {
    const found = [];
    for (const name of s.applications) {
      if (await orNull(aws, ["deploy", "get-application", "--application-name", name], ["ApplicationDoesNotExistException"])) found.push(item(`CodeDeploy application ${name}`, FREE));
    }
    return found;
  },
  async roles(aws, s) {
    const found = [];
    for (const name of s.names) if (await orNull(aws, ["iam", "get-role", "--role-name", name], ["NoSuchEntity"])) found.push(item(`IAM role ${name}`, FREE));
    return found;
  },
  async ecs(aws, s) {
    const found = [];
    const svcs = await aws(["ecs", "describe-services", "--cluster", s.cluster, "--services", ...s.services]).catch((e) => (e.code === "ClusterNotFoundException" ? {} : Promise.reject(e)));
    for (const v of (svcs.services || []).filter((x) => x.status !== "INACTIVE")) found.push(item(`ECS service ${v.serviceName} (${v.runningCount} tasks)`, v.runningCount ? HOURLY : FREE, v.runningCount * PRICES.fargateTask || undefined));
    const cl = await aws(["ecs", "describe-clusters", "--clusters", s.cluster]);
    if ((cl.clusters || []).some((c) => c.status === "ACTIVE")) found.push(item(`ECS cluster ${s.cluster}`, FREE));
    for (const g of s.logGroups || []) {
      const out = await aws(["logs", "describe-log-groups", "--log-group-name-prefix", g]);
      if ((out.logGroups || []).some((x) => x.logGroupName === g)) found.push(item(`log group ${g}`, STORAGE));
    }
    return found;
  },
  async ecr(aws, s) {
    const found = [];
    for (const name of s.names) if (await orNull(aws, ["ecr", "describe-repositories", "--repository-names", name], ["RepositoryNotFoundException"])) found.push(item(`ECR repository ${name}`, STORAGE));
    return found;
  },
  async cloudFront(aws, s) {
    const list = await aws(["cloudfront", "list-distributions"]);
    return (list.DistributionList?.Items || [])
      .filter((d) => (d.Origins?.Items || []).some((o) => o.DomainName.includes(s.originContains)))
      .map((d) => item(`CloudFront distribution ${d.Id} (${d.Enabled === false ? "disabled" : "enabled"})`, "billed per request"));
  },
  async waf(aws, s) {
    const list = await aws(["wafv2", "list-web-acls", "--scope", "CLOUDFRONT", "--region", "us-east-1"]);
    return (list.WebACLs || []).filter((a) => s.names.includes(a.Name)).map((a) => item(`WAF web ACL ${a.Name}`, SMALL));
  },
  async eks(aws, s) {
    const c = await orNull(aws, ["eks", "describe-cluster", "--name", s.cluster], ["ResourceNotFoundException"]);
    return c ? [item(`EKS cluster ${s.cluster} (${c.cluster?.status}; its nodes and NAT gateway are extra)`, HOURLY, PRICES.eksCluster)] : [];
  },
  async users(aws, s) {
    const found = [];
    for (const name of s.names) if (await orNull(aws, ["iam", "get-user", "--user-name", name], ["NoSuchEntity"])) found.push(item(`IAM user ${name}`, FREE));
    return found;
  },
  async groups(aws, s) {
    const found = [];
    for (const name of s.names) if (await orNull(aws, ["iam", "get-group", "--group-name", name], ["NoSuchEntity"])) found.push(item(`IAM group ${name}`, FREE));
    return found;
  },
  async efs(aws, s) {
    const out = await aws(["efs", "describe-file-systems"]);
    return (out.FileSystems || []).filter((f) => s.names.includes(f.Name)).map((f) => item(`EFS file system ${f.Name} (${f.FileSystemId})`, STORAGE));
  },
  async labBuckets(aws, s) {
    const out = await aws(["s3api", "list-buckets"]);
    return (out.Buckets || []).filter((b) => b.Name.includes(s.contains)).map((b) => item(`bucket ${b.Name}`, STORAGE));
  },
  async stacks() {
    return []; // lab leftovers lists every tt- stack itself
  },
  async note() {
    return [];
  },
};

/** Everything the stages' clean-up lists still finds, newest stage first: [{ stage, what, billing }]. */
export async function findLeftovers(aws, stages) {
  const out = [];
  for (const { n, stage } of stages) {
    for (const step of stage.cleanup?.steps || []) {
      const find = FINDERS[step.type];
      if (!find) continue;
      // Several stages name the same resource (tt-web-1 in 7 and 16): list it once, under the newest.
      for (const f of await find(aws, step)) if (!out.some((o) => o.what === f.what)) out.push({ stage: n, ...f });
    }
  }
  return out;
}
