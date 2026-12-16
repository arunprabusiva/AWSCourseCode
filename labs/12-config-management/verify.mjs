// Stage 12 checks: every web server has the playbook's upload limit, and the new limit came from a merged pull request.
// Read-only: ssm list calls (the output of the Run Command you ran in the lab), ec2 describe, and your public fork.
// The tool never runs anything on a server.
import { pass, fail, skip } from "../../tools/lab/checks/common.mjs";
import { forkFileCheck } from "../../tools/lab/checks/github.mjs";
import { noOpenPorts } from "../07-ec2/verify.mjs";

const PAGE = { ansible: "module-33-ansible", playbooks: "s12-playbooks", console: "s12-console-tour", lab: "s12-lab" };
const LIMITS = ["10m", "20m"]; // web.yml before and after the lab's pull request

/** The newest Run Command that read client_max_body_size, with each server's answer; null if there is none. */
async function survey(ctx) {
  if (!("survey" in ctx.memo)) {
    const out = await ctx.aws(["ssm", "list-commands", "--filters", "key=DocumentName,value=AWS-RunShellScript"]);
    const command = (out.Commands || [])
      .filter((c) => (c.Parameters?.commands || []).some((line) => /grep.*client_max_body_size/.test(line)))
      .sort((a, b) => String(b.RequestedDateTime).localeCompare(String(a.RequestedDateTime)))[0];
    if (!command) ctx.memo.survey = null;
    else {
      const list = await ctx.aws(["ssm", "list-command-invocations", "--command-id", command.CommandId, "--details"]);
      ctx.memo.survey = (list.CommandInvocations || []).map((i) => ({
        id: i.InstanceId,
        limits: [...(i.CommandPlugins || []).map((p) => p.Output || "").join("\n").matchAll(/client_max_body_size\s+([^\s;]+);/g)].map((m) => m[1]),
      }));
    }
  }
  return ctx.memo.survey;
}

export default function checks() {
  return [
    {
      id: "s12.fleet.asked",
      title: "You asked the whole fleet for its upload limit with Run Command",
      run: async (ctx) => {
        const servers = await survey(ctx);
        if (!servers) return fail("No Run Command that reads client_max_body_size in the last 30 days.", PAGE.console, "Run Command > AWS-RunShellScript > grep -h client_max_body_size /etc/nginx/conf.d/*.conf > targets tag Project = ThendralTasks.");
        const answered = servers.filter((s) => s.limits.length);
        return answered.length
          ? pass(`${answered.length} of ${servers.length} server(s) reported a limit`)
          : fail("The newest run reached no server that has the setting.", PAGE.console, "Check the target tag Project = ThendralTasks, that the server is running and Online in Systems Manager, and that the playbook ran on it.");
      },
    },
    {
      id: "s12.fleet.same-limit",
      title: "Every web server has the playbook's limit",
      run: async (ctx) => {
        const answered = ((await survey(ctx)) || []).filter((s) => s.limits.length);
        if (!answered.length) return skip("needs a Run Command result");
        const wrong = answered.filter((s) => s.limits.some((l) => !LIMITS.includes(l)));
        if (wrong.length) return fail(`${wrong.map((s) => `${s.id} has ${s.limits.join(", ")}`).join("; ")}: not a value from web.yml, so it was changed by hand.`, PAGE.ansible, "Run the playbook on that server again, then ask the fleet once more with Run Command.");
        const limits = [...new Set(answered.flatMap((s) => s.limits))];
        return limits.length === 1
          ? pass(limits[0])
          : fail(`The servers disagree: ${answered.map((s) => `${s.id} ${s.limits.join(", ")}`).join("; ")}.`, PAGE.ansible, "git -C ~/tt pull and run the playbook on every server, then run the command again.");
      },
    },
    forkFileCheck({
      id: "s12.fork.limit",
      title: "The 20m limit is in config/web.yml on your fork's main",
      file: "config/web.yml",
      pattern: /^\s*upload_limit:\s*["']?20m["']?\s*(#.*)?$/m,
      found: "upload_limit: 20m",
      missing: "config/web.yml on main does not say upload_limit: 20m.",
      pageKey: PAGE.lab,
      hint: "Change it on a branch in your fork and merge the pull request: the file is the truth, not the server.",
    }),
    noOpenPorts("s12.sg.no-ssh", [22], PAGE.playbooks),
  ];
}
