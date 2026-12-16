// Stage 15 checks: a private, versioned, tidy bucket, and one EFS folder shared by two servers.
// Run them BEFORE cleaning up: both labs end by deleting everything.
// Read-only: s3api, efs and ec2 list/get/describe calls. No object is downloaded.
import { pass, fail, skip, orNull, flattenRules, isWorld, opensToWorld } from "../../tools/lab/checks/common.mjs";

const PAGE = { s3: "module-09-s3", access: "s15-s3-access", s3lab: "s3-lab", efs: "module-15-efs", efslab: "efs-lab", wrong: "s15-when-it-goes-wrong" };
const FILE = "notes.txt";
const EFS = "storage-lab-efs";

async function bucket(ctx) {
  if (!("bucket" in ctx.memo)) {
    const out = await ctx.aws(["s3api", "list-buckets"]);
    const names = (out.Buckets || []).map((b) => b.Name).filter((n) => n.includes("storage-lab"));
    if (names.length > 1) throw new Error(`More than one bucket has storage-lab in its name (${names.join(", ")}). Delete the ones you do not need.`);
    ctx.memo.bucket = names[0] || null;
  }
  return ctx.memo.bucket;
}
async function fileSystem(ctx) {
  if (!("fs" in ctx.memo)) {
    const out = await ctx.aws(["efs", "describe-file-systems"]);
    ctx.memo.fs = (out.FileSystems || []).find((f) => f.Name === EFS && f.LifeCycleState !== "deleted") || null;
  }
  return ctx.memo.fs;
}
async function mountTargets(ctx) {
  ctx.memo.mounts ??= (await ctx.aws(["efs", "describe-mount-targets", "--file-system-id", (await fileSystem(ctx)).FileSystemId])).MountTargets || [];
  return ctx.memo.mounts;
}
async function servers(ctx) {
  if (!ctx.memo.servers) {
    const out = await ctx.aws(["ec2", "describe-instances", "--filters", "Name=tag:Name,Values=efs-lab", "Name=instance-state-name,Values=pending,running"]);
    ctx.memo.servers = (out.Reservations || []).flatMap((r) => r.Instances || []);
  }
  return ctx.memo.servers;
}
const groupIds = (instances) => [...new Set(instances.flatMap((i) => (i.SecurityGroups || []).map((g) => g.GroupId)))];
async function groups(ctx, ids) {
  return ids.length ? (await ctx.aws(["ec2", "describe-security-groups", "--group-ids", ...ids])).SecurityGroups || [] : [];
}

const withBucket = (run) => async (ctx) => {
  const name = await bucket(ctx);
  return name ? run(ctx, name) : skip("needs the lab bucket");
};
const withFileSystem = (run) => async (ctx) => ((await fileSystem(ctx)) ? run(ctx) : skip(`needs ${EFS}`));

export default function checks() {
  return [
    {
      id: "s15.bucket.found",
      title: "The S3 lab's bucket exists",
      run: async (ctx) => {
        const name = await bucket(ctx);
        return name
          ? pass(name)
          : fail("No bucket with storage-lab in its name.", PAGE.s3lab, "Name it <yourname>-storage-lab-<number>. If you already deleted it, the S3 half cannot be checked any more: verify first, clean up after.");
      },
    },
    {
      id: "s15.bucket.private",
      title: "Block all public access is on",
      run: withBucket(async (ctx, name) => {
        const out = await orNull(ctx.aws, ["s3api", "get-public-access-block", "--bucket", name], ["NoSuchPublicAccessBlockConfiguration"]);
        const c = out?.PublicAccessBlockConfiguration || {};
        return ["BlockPublicAcls", "IgnorePublicAcls", "BlockPublicPolicy", "RestrictPublicBuckets"].every((k) => c[k])
          ? pass("all four settings on")
          : fail(`${name} can be opened to the public.`, PAGE.access, "Permissions > Block public access > Edit > Block all public access.");
      }),
    },
    {
      id: "s15.bucket.versioning",
      title: "Versioning is on",
      run: withBucket(async (ctx, name) => {
        const { Status } = await ctx.aws(["s3api", "get-bucket-versioning", "--bucket", name]);
        return Status === "Enabled" ? pass("Enabled") : fail(`Versioning is ${Status || "off"}: an overwrite or a delete loses the file.`, PAGE.s3, "Properties > Bucket Versioning > Edit > Enable.");
      }),
    },
    {
      id: "s15.object.recovered",
      title: `${FILE} has two versions and is visible again`,
      run: withBucket(async (ctx, name) => {
        const out = await ctx.aws(["s3api", "list-object-versions", "--bucket", name, "--prefix", FILE]);
        const versions = (out.Versions || []).filter((v) => v.Key === FILE);
        if (versions.length < 2) return fail(`${FILE} has ${versions.length} version(s), expected at least 2.`, PAGE.s3lab, "With versioning on, upload the changed file again with the same name.");
        return (out.DeleteMarkers || []).some((m) => m.Key === FILE && m.IsLatest)
          ? fail(`${FILE} is still hidden by a delete marker.`, PAGE.s3lab, "Show versions > select only the delete marker > Delete. The newest version is visible again.")
          : pass(`${versions.length} versions, no delete marker on top`);
      }),
    },
    {
      id: "s15.bucket.lifecycle",
      title: "A lifecycle rule deletes old versions after 30 days",
      run: withBucket(async (ctx, name) => {
        const out = await orNull(ctx.aws, ["s3api", "get-bucket-lifecycle-configuration", "--bucket", name], ["NoSuchLifecycleConfiguration"]);
        const rules = (out?.Rules || []).filter((r) => r.NoncurrentVersionExpiration);
        if (!rules.length) return fail("No lifecycle rule removes noncurrent versions, so every overwrite is stored and billed for ever.", PAGE.s3lab, "Management > Create lifecycle rule: tidy-old-versions, Permanently delete noncurrent versions, 30 days.");
        const rule = rules.find((r) => r.Status === "Enabled");
        if (!rule) return fail(`The lifecycle rule ${rules[0].ID} is disabled.`, PAGE.s3lab, "Management > select the rule > Actions > Enable.");
        const days = rule.NoncurrentVersionExpiration.NoncurrentDays;
        return days === 30 ? pass(`${rule.ID}, 30 days`) : fail(`${rule.ID} deletes noncurrent versions after ${days} days, not 30.`, PAGE.s3lab, "Edit the rule: 30 days is your time to notice a mistake.");
      }),
    },
    {
      id: "s15.efs.found",
      title: `${EFS} is available`,
      run: async (ctx) => {
        const fs = await fileSystem(ctx);
        if (!fs) return fail(`No EFS file system named ${EFS} in this Region.`, PAGE.efslab, "Create it as in the lab. If you already deleted it, the EFS half cannot be checked any more: verify first, clean up after.");
        return fs.LifeCycleState === "available" ? pass(fs.FileSystemId) : fail(`${EFS} is ${fs.LifeCycleState}.`, PAGE.efslab, "Wait a minute and verify again.");
      },
    },
    {
      id: "s15.efs.two-zones",
      title: "It has mount targets in at least two Availability Zones",
      run: withFileSystem(async (ctx) => {
        const zones = [...new Set((await mountTargets(ctx)).filter((m) => m.LifeCycleState === "available").map((m) => m.AvailabilityZoneName))].sort();
        return zones.length >= 2
          ? pass(zones.join(", "))
          : fail(`Mount targets: ${zones.join(", ") || "none"}.`, PAGE.efs, "EFS > the file system > Network > Manage: add a mount target in each zone, so one zone's problem does not take the folder away.");
      }),
    },
    {
      id: "s15.efs.nfs-scoped",
      title: "Only the servers' security group reaches it (NFS 2049)",
      run: withFileSystem(async (ctx) => {
        const ids = new Set();
        for (const m of await mountTargets(ctx)) {
          const out = await ctx.aws(["efs", "describe-mount-target-security-groups", "--mount-target-id", m.MountTargetId]);
          for (const id of out.SecurityGroups || []) ids.add(id);
        }
        const nfs = (await groups(ctx, [...ids])).flatMap((g) => flattenRules(g.IpPermissions)).filter((r) => r.protocol === "all" || (r.from <= 2049 && 2049 <= r.to));
        if (nfs.some((r) => isWorld(r.source))) return fail("The mount targets allow NFS from the whole internet.", PAGE.efs, "Allow TCP 2049 from the servers' security group (instance-sg-...) instead of 0.0.0.0/0.");
        const mine = groupIds(await servers(ctx));
        if (!mine.length) return skip("needs the efs-lab servers to compare with");
        return nfs.some((r) => mine.includes(r.source))
          ? pass("2049 from the servers' group")
          : fail("The mount targets do not allow NFS (TCP 2049) from the efs-lab servers' security group, so the mount hangs.", PAGE.wrong, "EFS > Network shows the mount targets' group: add an inbound NFS rule with the servers' group as its source.");
      }),
    },
    {
      id: "s15.servers.two",
      title: "Two efs-lab servers run with tt-ec2-ssm-role",
      run: async (ctx) => {
        const running = (await servers(ctx)).filter((i) => i.State.Name === "running");
        if (running.length < 2) return fail(`${running.length} efs-lab server(s) running, expected 2.`, PAGE.efslab, "Launch both with Number of instances 2. Verify before you terminate them.");
        const without = running.filter((i) => !(i.IamInstanceProfile?.Arn || "").endsWith("/tt-ec2-ssm-role"));
        return without.length
          ? fail(`No tt-ec2-ssm-role on ${without.map((i) => i.InstanceId).join(", ")}.`, PAGE.efslab, "Actions > Security > Modify IAM role, so Session Manager can reach it.")
          : pass(running.map((i) => i.InstanceId).join(", "));
      },
    },
    {
      id: "s15.servers.no-ssh",
      title: "They do not open SSH to the internet",
      run: async (ctx) => {
        const list = await servers(ctx);
        if (!list.length) return skip("needs the efs-lab servers");
        const open = (await groups(ctx, groupIds(list))).filter((g) => flattenRules(g.IpPermissions).some((r) => opensToWorld(r, 22)));
        return open.length
          ? fail(`${open.map((g) => g.GroupName).join(", ")} allows SSH from anywhere.`, PAGE.efslab, "Remove the rule: Session Manager needs no inbound port.")
          : pass("port 22 is closed to the internet");
      },
    },
  ];
}
