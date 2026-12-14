// Stage 14 checks: tt-db, the managed PostgreSQL database.
// Read-only: rds and ec2 describe calls.
import { pass, fail, skip, warn, findVpc, findSecurityGroup, flattenRules, isWorld, orNull, groupNames } from "../../tools/lab/checks/common.mjs";

const PAGE = { concept: "module-22-rds", backups: "s14-backups-ha", connect: "s14-connecting", console: "s14-console-tour", lab: "s14-lab" };

async function db(ctx) {
  if (!("db" in ctx.memo)) {
    const out = await orNull(ctx.aws, ["rds", "describe-db-instances", "--db-instance-identifier", "tt-db"], ["DBInstanceNotFound", "DBInstanceNotFoundFault"]);
    ctx.memo.db = out?.DBInstances?.[0] || null;
  }
  return ctx.memo.db;
}
const need = async (ctx) => (await db(ctx)) || null;

export default function checks() {
  return [
    {
      id: "s14.db.found",
      title: "tt-db exists and runs PostgreSQL",
      run: async (ctx) => {
        const d = await db(ctx);
        if (!d) return fail("No RDS database with the identifier tt-db in this Region.", PAGE.console, "Create it as on the console page; the identifier must be exactly tt-db.");
        if (d.Engine !== "postgres") return fail(`tt-db runs ${d.Engine}, not PostgreSQL.`, PAGE.console, "Thendral Tasks needs PostgreSQL. Create a new database with engine PostgreSQL.");
        return pass(`PostgreSQL ${d.EngineVersion}, ${d.DBInstanceClass}, ${d.DBInstanceStatus}`);
      },
    },
    {
      id: "s14.db.class",
      title: "A Free Tier class (db.t4g.micro or db.t3.micro)",
      run: async (ctx) => {
        const d = await need(ctx);
        if (!d) return skip("needs tt-db");
        return ["db.t4g.micro", "db.t3.micro"].includes(d.DBInstanceClass)
          ? pass(d.DBInstanceClass)
          : warn(`tt-db is ${d.DBInstanceClass}, which is billed every hour beyond the Free Tier.`, PAGE.console);
      },
    },
    {
      id: "s14.db.private",
      title: "Not publicly accessible",
      run: async (ctx) => {
        const d = await need(ctx);
        if (!d) return skip("needs tt-db");
        return d.PubliclyAccessible
          ? fail("tt-db is publicly accessible: it has an address on the internet.", PAGE.concept, "Modify > Connectivity > Additional configuration > Not publicly accessible > Apply immediately. Only the app servers should reach it, inside the VPC.")
          : pass("private");
      },
    },
    {
      id: "s14.db.encrypted",
      title: "Storage is encrypted",
      run: async (ctx) => {
        const d = await need(ctx);
        if (!d) return skip("needs tt-db");
        return d.StorageEncrypted
          ? pass(`encrypted (${(d.KmsKeyId || "").split("/").pop() || "KMS"})`)
          : fail("tt-db's storage is not encrypted.", PAGE.connect, "Encryption cannot be turned on later. Take a snapshot, copy it with encryption on, restore from the copy, then delete the old database.");
      },
    },
    {
      id: "s14.db.backups",
      title: "Automated backups are kept 7 days",
      run: async (ctx) => {
        const d = await need(ctx);
        if (!d) return skip("needs tt-db");
        const days = d.BackupRetentionPeriod ?? 0;
        if (days === 0) return fail("Automated backups are off: no point-in-time restore is possible.", PAGE.backups, "Modify > Backup > retention 7 days > Apply immediately.");
        return days >= 7 ? pass(`${days} days`) : fail(`Backups are kept ${days} day(s); the course uses 7.`, PAGE.backups, "Modify > Backup > retention 7 days.");
      },
    },
    {
      id: "s14.db.secret",
      title: "RDS manages the password in Secrets Manager",
      run: async (ctx) => {
        const d = await need(ctx);
        if (!d) return skip("needs tt-db");
        return d.MasterUserSecret?.SecretArn
          ? pass(`secret ${d.MasterUserSecret.SecretStatus || "active"}`)
          : fail("tt-db's master password is not managed in Secrets Manager.", PAGE.connect, "Modify > Settings > Manage master credentials in AWS Secrets Manager. Then the password is never typed or stored in a file.");
      },
    },
    {
      id: "s14.db.security-group",
      title: "Only tt-db-sg is attached",
      run: async (ctx) => {
        const d = await need(ctx);
        if (!d) return skip("needs tt-db");
        const ids = (d.VpcSecurityGroups || []).map((g) => g.VpcSecurityGroupId);
        const names = await groupNames(ctx.aws, ids);
        const list = ids.map((id) => names[id] || id);
        return list.length === 1 && list[0] === "tt-db-sg"
          ? pass("tt-db-sg")
          : fail(`tt-db has ${list.join(", ") || "no security group"}.`, PAGE.console, "Modify > Connectivity > Security group: keep only tt-db-sg (remove default).");
      },
    },
    {
      id: "s14.sg.app-only",
      title: "tt-db-sg allows PostgreSQL only from security groups, never from an address range",
      run: async (ctx) => {
        const vpc = await findVpc(ctx.aws);
        const sg = vpc ? await findSecurityGroup(ctx.aws, vpc.VpcId, "tt-db-sg") : null;
        if (!sg) return skip("needs tt-db-sg in tt-vpc");
        const rules = flattenRules(sg.IpPermissions || []);
        const byRange = rules.filter((r) => !r.source.startsWith("sg-"));
        if (byRange.some((r) => isWorld(r.source))) return fail("tt-db-sg is open to the whole internet.", PAGE.concept, "Delete that rule now, and check the database password has not leaked.");
        if (byRange.length) return fail(`tt-db-sg allows ${byRange.map((r) => r.source).join(", ")}.`, PAGE.concept, "Use the app's security group (tt-web-sg, later tt-api-task-sg) as the source, so only those servers can connect, wherever their addresses move.");
        const names = await groupNames(ctx.aws, rules.map((r) => r.source));
        return rules.length ? pass(`5432 from ${[...new Set(rules.map((r) => names[r.source] || r.source))].join(", ")}`) : fail("tt-db-sg has no inbound rule: the app cannot connect.", PAGE.lab, "Add PostgreSQL 5432 from tt-web-sg.");
      },
    },
  ];
}
