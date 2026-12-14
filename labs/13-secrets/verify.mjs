// Stage 13 checks: the database URL lives in Parameter Store, encrypted, and the server role reads only /tt/prod/*.
// Read-only: ssm describe, iam get/list, ec2 describe, and an HTTP request to tt-web-1.
import { pass, fail, skip, inlinePolicies } from "../../tools/lab/checks/common.mjs";
import { instance } from "../07-ec2/verify.mjs";

const PAGE = { secrets: "s13-secrets", kms: "module-18-kms", console: "s13-console-tour", lab: "s13-lab" };
const NAME = "/tt/prod/database-url";

export default function checks() {
  return [
    {
      id: "s13.parameter.secure",
      title: `${NAME} is a SecureString`,
      run: async (ctx) => {
        const out = await ctx.aws(["ssm", "describe-parameters", "--parameter-filters", `Key=Name,Values=${NAME}`]);
        const p = out.Parameters?.[0];
        if (!p) return fail(`No parameter ${NAME}.`, PAGE.lab, "Create it with put-parameter --type SecureString, as in the lab.");
        return p.Type === "SecureString"
          ? pass(`SecureString, version ${p.Version}, key ${(p.KeyId || "alias/aws/ssm").split("/").pop()}`)
          : fail(`${NAME} is a ${p.Type}: the password is stored in plain text.`, PAGE.secrets, "The type cannot be changed in place: delete it and put it again with --type SecureString (then rotate the password, because it was readable).");
      },
    },
    {
      id: "s13.role.scoped",
      title: "tt-ec2-ssm-role reads parameters only under /tt/prod/",
      run: async (ctx) => {
        const policies = await inlinePolicies(ctx.aws, "tt-ec2-ssm-role");
        const reads = policies.flatMap((p) => p.statements.filter((s) => s.Effect === "Allow" && s.Action.some((a) => /^ssm:(GetParameter|GetParameters|GetParametersByPath|\*)$|^\*$/i.test(a))));
        if (!reads.length) return fail("tt-ec2-ssm-role has no inline policy that allows ssm:GetParameter: the server cannot read the URL at start-up.", PAGE.lab, "Add the inline policy tt-read-prod-config from the lab.");
        const wide = reads.flatMap((s) => s.Resource).filter((r) => !/:parameter\/tt\/prod\//.test(r));
        return wide.length
          ? fail(`The role can read parameters at ${wide.join(", ")}.`, PAGE.secrets, "Limit the Resource to arn:aws:ssm:<Region>:<account>:parameter/tt/prod/*, so a stolen server cannot read other environments' secrets.")
          : pass(policies.map((p) => p.name).join(", "));
      },
    },
    {
      id: "s13.http.storage",
      title: "The app still uses PostgreSQL with the URL from Parameter Store",
      run: async (ctx) => {
        const i = await instance(ctx);
        if (!i || i.State.Name !== "running" || !i.PublicIpAddress) return skip("needs tt-web-1 running (the lab lets you stop it at the end)");
        const res = await ctx.http(`http://${i.PublicIpAddress}/api/info`);
        let info = null;
        try { info = res.ok ? JSON.parse(res.body) : null; } catch { /* not JSON */ }
        if (!info) return fail(`http://${i.PublicIpAddress}/api/info did not answer (${res.status || res.error}).`, PAGE.lab, "journalctl -u thendral-api -n 50: the fetch script runs before the API; an AccessDenied there means the role policy.");
        return info.storage === "postgres" ? pass("storage postgres") : fail(`storage is ${info.storage}: the service started without DATABASE_URL.`, PAGE.lab, "Check the drop-in (EnvironmentFile=-/run/thendral/env) and that /opt/thendral/fetch-config.sh ran: journalctl -u thendral-api.");
      },
    },
  ];
}
