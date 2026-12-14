// Stage 10 checks: Thendral Tasks served by tt-web-1 through Nginx, with PostgreSQL.
// Read-only: describe-* calls and HTTP requests to the public address.
import { pass, fail, skip } from "../../tools/lab/checks/common.mjs";
import { instance, noOpenPorts } from "../07-ec2/verify.mjs";

const PAGE = { how: "s10-concept", runbook: "s10-runbook", lab: "s10-lab" };

async function base(ctx) {
  const i = await instance(ctx);
  if (!i) return { skip: "needs tt-web-1" };
  if (i.State.Name !== "running") return { skip: `tt-web-1 is ${i.State.Name}; start it to test the app` };
  if (!i.PublicIpAddress) return { skip: "tt-web-1 has no public IPv4 address" };
  return { url: `http://${i.PublicIpAddress}` };
}

function json(body) {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

export default function checks() {
  return [
    {
      id: "s10.http.health",
      title: "/api/health answers ok through Nginx on port 80",
      run: async (ctx) => {
        const b = await base(ctx);
        if (b.skip) return skip(b.skip);
        const res = await ctx.http(`${b.url}/api/health`);
        if (!res.ok) {
          return res.status === 502
            ? fail("Nginx answered 502: it cannot reach the API on 127.0.0.1:3000.", PAGE.runbook, "On the server: systemctl status thendral-api and journalctl -u thendral-api -n 50. The API is down or failed to start (often DATABASE_URL).")
            : fail(`${b.url}/api/health did not answer ok (${res.status || res.error}).`, PAGE.lab, "Check Nginx is running (systemctl status nginx) and the thendral.conf site is installed (sudo nginx -t).");
        }
        return json(res.body)?.status === "ok" ? pass(`${b.url}/api/health`) : fail(`Unexpected answer: ${String(res.body).slice(0, 80)}`, PAGE.runbook);
      },
    },
    {
      id: "s10.http.storage",
      title: "The API stores tasks in PostgreSQL",
      run: async (ctx) => {
        const b = await base(ctx);
        if (b.skip) return skip(b.skip);
        const res = await ctx.http(`${b.url}/api/info`);
        const info = res.ok ? json(res.body) : null;
        if (!info) return skip("needs /api/info to answer");
        return info.storage === "postgres"
          ? pass(`storage postgres, version ${info.version}`)
          : fail(`/api/info says storage ${info.storage}: tasks vanish when the service restarts.`, PAGE.lab, "DATABASE_URL is not reaching the service: check /etc/thendral/api.env and the EnvironmentFile line, then sudo systemctl restart thendral-api.");
      },
    },
    {
      id: "s10.http.frontend",
      title: "The React frontend is served at /",
      run: async (ctx) => {
        const b = await base(ctx);
        if (b.skip) return skip(b.skip);
        const res = await ctx.http(`${b.url}/`);
        if (!res.ok) return fail(`${b.url}/ did not answer (${res.status || res.error}).`, PAGE.lab);
        return /<div id="root">/.test(res.body)
          ? pass("the app's page")
          : fail("Port 80 serves another page (probably the stage 7 placeholder).", PAGE.lab, "Remove the placeholder site that claims default_server, then sudo nginx -t && sudo systemctl reload nginx.");
      },
    },
    noOpenPorts("s10.sg.closed", [22, 3000, 5432], PAGE.how),
  ];
}
