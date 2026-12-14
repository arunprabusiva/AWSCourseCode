// Stage 21 checks: CodeDeploy to tt-web-asg with rollback, and GitHub Actions deploying with OIDC, no keys.
// Read-only: deploy and iam get/list calls.
import { pass, fail, skip, orNull } from "../../tools/lab/checks/common.mjs";

const PAGE = { cd: "module-26-code-deploy", oidc: "s21-oidc", console: "s21-console-tour", lab1: "s21-codedeploy-lab", lab2: "s21-actions-lab", wrong: "s21-when-it-goes-wrong" };
const GITHUB = "token.actions.githubusercontent.com";

async function group(ctx) {
  if (!("dg" in ctx.memo)) {
    const out = await orNull(ctx.aws, ["deploy", "get-deployment-group", "--application-name", "tt-web", "--deployment-group-name", "tt-web-dg"], ["ApplicationDoesNotExistException", "DeploymentGroupDoesNotExistException"]);
    ctx.memo.dg = out?.deploymentGroupInfo || null;
  }
  return ctx.memo.dg;
}
async function deployRole(ctx) {
  if (!("role" in ctx.memo)) {
    const out = await orNull(ctx.aws, ["iam", "get-role", "--role-name", "tt-github-deploy"], ["NoSuchEntity"]);
    let doc = out?.Role?.AssumeRolePolicyDocument || null;
    if (typeof doc === "string") doc = JSON.parse(decodeURIComponent(doc));
    ctx.memo.role = out ? { ...out.Role, trust: doc } : null;
  }
  return ctx.memo.role;
}

export default function checks() {
  return [
    {
      id: "s21.dg.found",
      title: "tt-web-dg deploys to tt-web-asg one server at a time",
      run: async (ctx) => {
        const g = await group(ctx);
        if (!g) return fail("No deployment group tt-web-dg in the application tt-web.", PAGE.lab1, "Create both as on the console page.");
        const asgs = (g.autoScalingGroups || []).map((a) => a.name);
        if (!asgs.includes("tt-web-asg")) return fail(`tt-web-dg targets ${asgs.join(", ") || "no Auto Scaling group"}.`, PAGE.lab1, "Edit the group: environment Amazon EC2 Auto Scaling groups → tt-web-asg, so new servers get the current release too.");
        return g.deploymentConfigName === "CodeDeployDefault.OneAtATime"
          ? pass("tt-web-asg, OneAtATime")
          : fail(`tt-web-dg uses ${g.deploymentConfigName}.`, PAGE.cd, "Use CodeDeployDefault.OneAtATime: a bad release then stops after one server, while the other still serves users.");
      },
    },
    {
      id: "s21.dg.rollback",
      title: "A failed deployment rolls back by itself",
      run: async (ctx) => {
        const g = await group(ctx);
        if (!g) return skip("needs tt-web-dg");
        const r = g.autoRollbackConfiguration || {};
        return r.enabled && (r.events || []).includes("DEPLOYMENT_FAILURE")
          ? pass("rollback on failure")
          : fail("Automatic rollback is off: a release that fails ValidateService stays half-deployed.", PAGE.wrong, "Edit tt-web-dg → Advanced → Rollbacks: roll back when a deployment fails.");
      },
    },
    {
      id: "s21.deploy.succeeded",
      title: "At least one deployment succeeded",
      run: async (ctx) => {
        const g = await group(ctx);
        if (!g) return skip("needs tt-web-dg");
        const out = await ctx.aws(["deploy", "list-deployments", "--application-name", "tt-web", "--deployment-group-name", "tt-web-dg", "--include-only-statuses", "Succeeded"]);
        const n = (out.deployments || []).length;
        return n ? pass(`${n} succeeded`) : fail("No deployment to tt-web-dg has succeeded yet.", PAGE.lab1, "Deployments → the failed one → View events: the failed lifecycle hook and its log say why.");
      },
    },
    {
      id: "s21.oidc.provider",
      title: "GitHub is an identity provider in IAM",
      run: async (ctx) => {
        const out = await ctx.aws(["iam", "list-open-id-connect-providers"]);
        return (out.OpenIDConnectProviderList || []).some((p) => p.Arn.endsWith(`/${GITHUB}`))
          ? pass(GITHUB)
          : fail(`No OpenID Connect provider for ${GITHUB}.`, PAGE.oidc, "IAM → Identity providers → Add provider → OpenID Connect, audience sts.amazonaws.com.");
      },
    },
    {
      id: "s21.role.trust",
      title: "tt-github-deploy trusts only your repository's main branch",
      run: async (ctx) => {
        const role = await deployRole(ctx);
        if (!role) return fail("No role named tt-github-deploy.", PAGE.lab2, "Create it with the web identity trust from the lab.");
        const stmts = [].concat(role.trust?.Statement || []).filter((s) => s.Effect === "Allow");
        const github = stmts.filter((s) => String(s.Principal?.Federated || "").endsWith(GITHUB));
        if (!github.length || github.length !== stmts.length) return fail("tt-github-deploy can be assumed by something other than GitHub's OIDC provider.", PAGE.oidc, "Keep one statement: Federated token.actions.githubusercontent.com, action sts:AssumeRoleWithWebIdentity.");
        const problems = [];
        for (const s of github) {
          const c = s.Condition || {};
          const flat = Object.values(c).reduce((a, x) => ({ ...a, ...x }), {});
          const sub = [].concat(flat[`${GITHUB}:sub`] || []);
          const aud = [].concat(flat[`${GITHUB}:aud`] || []);
          if (!aud.includes("sts.amazonaws.com")) problems.push("no aud condition sts.amazonaws.com");
          if (!sub.length) problems.push("no sub condition: any GitHub repository in the world could assume it");
          for (const v of sub) if (!/^repo:[^*:]+\/[^*:]+:ref:refs\/heads\/main$/.test(v)) problems.push(`sub ${v} is wider than one repository's main branch`);
        }
        return problems.length ? fail(problems.join("; "), PAGE.oidc, "Set the condition StringEquals token.actions.githubusercontent.com:sub = repo:<you>/AWSCourseCode:ref:refs/heads/main.") : pass("repo:…:ref:refs/heads/main");
      },
    },
  ];
}
