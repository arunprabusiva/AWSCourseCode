// Stage 18 checks: alarms that reach a person, a dashboard, an audit trail and a change alert.
// Read-only: sns, cloudwatch, cloudtrail, events and ec2 describe/get/list calls.
import { pass, fail, skip, findVpc, findSecurityGroup, orNull } from "../../tools/lab/checks/common.mjs";

const PAGE = { cw: "module-13-cloudwatch", alarms: "s18-alarms", trail: "module-21-cloudtrail", console: "s18-console-tour", lab: "s18-lab" };
const ALARMS = {
  "tt-unhealthy-hosts": { metric: "UnHealthyHostCount", ok: true },
  "tt-alb-5xx": { metric: "HTTPCode_ELB_5XX_Count" },
  "tt-db-storage": { metric: "FreeStorageSpace" },
};

async function topicArn(ctx) {
  if (!("topic" in ctx.memo)) {
    const out = await ctx.aws(["sns", "list-topics"]);
    ctx.memo.topic = (out.Topics || []).map((t) => t.TopicArn).find((a) => a.endsWith(":tt-alerts")) || null;
  }
  return ctx.memo.topic;
}
async function alarms(ctx) {
  if (!("alarms" in ctx.memo)) {
    const out = await ctx.aws(["cloudwatch", "describe-alarms", "--alarm-names", ...Object.keys(ALARMS)]);
    ctx.memo.alarms = Object.fromEntries((out.MetricAlarms || []).map((a) => [a.AlarmName, a]));
  }
  return ctx.memo.alarms;
}

export default function checks() {
  return [
    {
      id: "s18.sns.confirmed",
      title: "tt-alerts has a confirmed email subscription",
      run: async (ctx) => {
        const arn = await topicArn(ctx);
        if (!arn) return fail("No SNS topic named tt-alerts.", PAGE.alarms, "SNS > Topics > Create topic: Standard, tt-alerts.");
        const out = await ctx.aws(["sns", "list-subscriptions-by-topic", "--topic-arn", arn]);
        const subs = (out.Subscriptions || []).filter((s) => s.Protocol === "email");
        if (!subs.length) return fail("tt-alerts has no email subscription: alarms would reach nobody.", PAGE.alarms, "Create subscription: Email, your address.");
        return subs.some((s) => s.SubscriptionArn && s.SubscriptionArn !== "PendingConfirmation")
          ? pass(`${subs.length} email subscription(s)`)
          : fail("The email subscription is still PendingConfirmation.", PAGE.alarms, "Open the email from AWS Notifications (check spam) and click Confirm subscription.");
      },
    },
    ...Object.entries(ALARMS).map(([name, spec]) => ({
      id: `s18.alarm.${name.replace(/^tt-/, "")}`,
      title: `${name} watches ${spec.metric} and notifies tt-alerts`,
      run: async (ctx) => {
        const a = (await alarms(ctx))[name];
        if (!a) return fail(`No alarm named ${name}.`, PAGE.lab, "Create it as in the lab step.");
        if (a.MetricName !== spec.metric) return fail(`${name} watches ${a.MetricName}, not ${spec.metric}.`, PAGE.alarms);
        const arn = await topicArn(ctx);
        if (!arn || !(a.AlarmActions || []).includes(arn)) return fail(`${name} does not notify tt-alerts when it goes to ALARM.`, PAGE.alarms, "Edit > Notification: in alarm, send to tt-alerts. An alarm nobody hears is a graph.");
        if (spec.ok && !(a.OKActions || []).includes(arn)) return fail(`${name} does not say when it recovers.`, PAGE.alarms, "Add a notification for the OK state too, so the person on call knows it is over.");
        if (a.TreatMissingData && a.TreatMissingData !== "notBreaching" && name !== "tt-db-storage") return fail(`${name} treats missing data as ${a.TreatMissingData}.`, PAGE.alarms, "Use not breaching: a quiet night has no requests, and that is not an outage.");
        return pass(`${a.StateValue}`);
      },
    })),
    {
      id: "s18.dashboard",
      title: "The dashboard thendral-prod exists",
      run: async (ctx) => {
        const out = await ctx.aws(["cloudwatch", "list-dashboards", "--dashboard-name-prefix", "thendral-prod"]);
        return (out.DashboardEntries || []).some((d) => d.DashboardName === "thendral-prod")
          ? pass("thendral-prod")
          : fail("No dashboard named thendral-prod.", PAGE.cw, "CloudWatch > Dashboards > Create dashboard.");
      },
    },
    {
      id: "s18.trail.logging",
      title: "tt-trail is multi-Region and logging",
      run: async (ctx) => {
        const out = await ctx.aws(["cloudtrail", "describe-trails"]);
        const t = (out.trailList || []).find((x) => x.Name === "tt-trail");
        if (!t) return fail("No trail named tt-trail.", PAGE.trail, "CloudTrail > Trails > Create trail. Event history keeps 90 days; a trail keeps everything, in your bucket.");
        const status = await ctx.aws(["cloudtrail", "get-trail-status", "--name", t.TrailARN || "tt-trail"]);
        if (!status.IsLogging) return fail("tt-trail exists but is not logging.", PAGE.trail, "Open the trail and choose Start logging.");
        if (!t.IsMultiRegionTrail) return fail("tt-trail records one Region only.", PAGE.trail, "Edit: apply the trail to all Regions, so activity in a Region you never use is still seen.");
        return status.LatestDeliveryError ? fail(`tt-trail cannot write to its bucket: ${status.LatestDeliveryError}`, PAGE.trail, "Check the bucket policy CloudTrail created was not changed.") : pass(`logging to ${t.S3BucketName}`);
      },
    },
    {
      id: "s18.events.sg-changes",
      title: "tt-sg-changes sends security group changes to tt-alerts",
      run: async (ctx) => {
        const rule = await orNull(ctx.aws, ["events", "describe-rule", "--name", "tt-sg-changes"], ["ResourceNotFoundException"]);
        if (!rule) return fail("No EventBridge rule named tt-sg-changes.", PAGE.trail, "EventBridge > Rules > Create rule, with the pattern from the CloudTrail page.");
        if (rule.State !== "ENABLED") return fail("tt-sg-changes is disabled.", PAGE.trail, "Enable the rule.");
        if (!/AuthorizeSecurityGroupIngress/.test(rule.EventPattern || "")) return fail("The rule's pattern does not match AuthorizeSecurityGroupIngress.", PAGE.trail, "Use the event pattern from the CloudTrail concepts page.");
        const targets = await ctx.aws(["events", "list-targets-by-rule", "--rule", "tt-sg-changes"]);
        const arn = await topicArn(ctx);
        return (targets.Targets || []).some((t) => t.Arn === arn) ? pass("→ tt-alerts") : fail("tt-sg-changes does not target tt-alerts.", PAGE.trail, "Edit targets: SNS topic tt-alerts.");
      },
    },
    {
      id: "s18.test-sg.deleted",
      title: "The throwaway tt-test-sg is deleted",
      run: async (ctx) => {
        const vpc = await findVpc(ctx.aws);
        if (!vpc) return skip("needs tt-vpc");
        const sg = await findSecurityGroup(ctx.aws, vpc.VpcId, "tt-test-sg");
        return sg ? fail("tt-test-sg still exists, with SSH open to the world.", PAGE.lab, "Delete it now: it was only there to trigger the alert.") : pass("gone");
      },
    },
  ];
}
