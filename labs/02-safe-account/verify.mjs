// Stage 2 checks: root locked away, and a monthly budget that warns on forecast and on actual spending.
// Read-only: iam get-account-summary and budgets describe calls.
import { pass, fail, skip, warn } from "../../tools/lab/checks/common.mjs";

const PAGE = { billing: "s02-billing", console: "s02-console-tour" };
const NAME = "tt-monthly";

async function summary(ctx) {
  ctx.memo.summary ??= (await ctx.aws(["iam", "get-account-summary"])).SummaryMap || {};
  return ctx.memo.summary;
}
async function budget(ctx) {
  if (!("budget" in ctx.memo)) {
    const out = await ctx.aws(["budgets", "describe-budgets", "--account-id", ctx.config.accountId]);
    const monthly = (out.Budgets || []).filter((b) => b.BudgetType === "COST" && b.TimeUnit === "MONTHLY");
    ctx.memo.budget = monthly.find((b) => b.BudgetName === NAME) || monthly[0] || null;
  }
  return ctx.memo.budget;
}
async function alerts(ctx) {
  const b = await budget(ctx);
  ctx.memo.alerts ??= (await ctx.aws(["budgets", "describe-notifications-for-budget", "--account-id", ctx.config.accountId, "--budget-name", b.BudgetName])).Notifications || [];
  return ctx.memo.alerts;
}

export default function checks() {
  return [
    {
      id: "s02.root.mfa",
      title: "The root user has MFA",
      run: async (ctx) => ((await summary(ctx)).AccountMFAEnabled
        ? pass("on")
        : fail("The root user has no MFA device.", PAGE.console, "Sign in as root once: account menu > Security credentials > Assign MFA device. Then sign out of root again.")),
    },
    {
      id: "s02.root.no-keys",
      title: "The root user has no access keys",
      run: async (ctx) => ((await summary(ctx)).AccountAccessKeysPresent
        ? fail("The root user has an access key: whoever finds it owns the account.", PAGE.console, "As root: account menu > Security credentials > Access keys > Deactivate, then Delete.")
        : pass("none")),
    },
    {
      id: "s02.budget.found",
      title: "A monthly cost budget exists",
      run: async (ctx) => {
        const b = await budget(ctx);
        if (!b) return fail("No monthly cost budget in this account.", PAGE.console, `Billing and Cost Management > Budgets > Create budget: Customize, Cost budget, Monthly, name ${NAME}.`);
        const limit = b.BudgetLimit ? `${Number(b.BudgetLimit.Amount)} ${b.BudgetLimit.Unit} a month` : "a planned limit";
        return b.BudgetName === NAME
          ? pass(`${NAME}, ${limit}`)
          : warn(`Your monthly budget is called ${b.BudgetName} (${limit}); the lessons call it ${NAME}. It protects you just the same.`, PAGE.console);
      },
    },
    {
      id: "s02.budget.alerts",
      title: "It warns on forecast and on actual spending",
      run: async (ctx) => {
        if (!(await budget(ctx))) return skip("needs a monthly budget");
        const types = new Set((await alerts(ctx)).map((n) => n.NotificationType));
        const missing = [["FORECASTED", "forecast"], ["ACTUAL", "actual"]].filter(([t]) => !types.has(t)).map(([, word]) => word);
        return missing.length
          ? fail(`The budget has no alert on ${missing.join(" or ")} spending.`, PAGE.billing, "Edit the budget > Alerts: 100% Forecasted warns early, 80% Actual warns when the money is really being spent.")
          : pass("forecast and actual");
      },
    },
    {
      id: "s02.budget.recipients",
      title: "Every alert reaches someone",
      run: async (ctx) => {
        const b = await budget(ctx);
        if (!b) return skip("needs a monthly budget");
        const list = await alerts(ctx);
        if (!list.length) return skip("needs an alert");
        const counts = [];
        for (const { NotificationType, ComparisonOperator, Threshold, ThresholdType } of list) {
          const out = await ctx.aws(["budgets", "describe-subscribers-for-notification", "--account-id", ctx.config.accountId, "--budget-name", b.BudgetName,
            "--notification", JSON.stringify({ NotificationType, ComparisonOperator, Threshold, ...(ThresholdType ? { ThresholdType } : {}) })]);
          counts.push((out.Subscribers || []).length);
        }
        const fewest = Math.min(...counts);
        if (!fewest) return fail("An alert on the budget has no recipient, so nobody hears it.", PAGE.console, "Edit the budget > Alerts > Email recipients.");
        return fewest === 1
          ? warn("An alert goes to one recipient only. Add a second person: a budget warns, it does not stop anything.", PAGE.billing)
          : pass(`at least ${fewest} recipients each`);
      },
    },
  ];
}
