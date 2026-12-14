// Stage 26 checks: CloudFront in front of a private bucket and tt-alb, HTTPS, and no way around it.
// Read-only: cloudfront, s3api, elbv2 and ec2 calls, and an HTTPS request to the distribution.
import { pass, fail, skip, findVpc, findSecurityGroup, flattenRules, isWorld } from "../../tools/lab/checks/common.mjs";
import { alb } from "../16-load-balancer/verify.mjs";

const PAGE = { cf: "module-19-cloudfront", https: "s26-https-acm", console: "s26-console-tour", lab: "s26-lab", wrong: "s26-when-it-goes-wrong" };
const CACHING_DISABLED = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad";

async function distribution(ctx) {
  if (!("dist" in ctx.memo)) {
    const a = await alb(ctx);
    const out = await ctx.aws(["cloudfront", "list-distributions"]);
    const items = out.DistributionList?.Items || [];
    ctx.memo.dist = items.find((d) => (d.Origins?.Items || []).some((o) => a && o.DomainName === a.DNSName)) || items.find((d) => d.Comment === "tt-web-cdn") || null;
  }
  return ctx.memo.dist;
}
const s3Origin = (d) => (d.Origins?.Items || []).find((o) => /\.s3[.-]/.test(o.DomainName) && /tt-frontend/.test(o.DomainName));

export default function checks() {
  return [
    {
      id: "s26.cdn.found",
      title: "A CloudFront distribution serves tt-frontend and tt-alb",
      run: async (ctx) => {
        const d = await distribution(ctx);
        if (!d) return fail("No CloudFront distribution with tt-alb as an origin.", PAGE.lab, "Create it as in the lab: the tt-frontend bucket as the default origin, tt-alb for /api/*.");
        if (!s3Origin(d)) return fail("The distribution has no tt-frontend bucket origin.", PAGE.lab);
        return pass(`${d.Id} (${d.DomainName}), ${d.Status}`);
      },
    },
    {
      id: "s26.cdn.https",
      title: "Viewers are sent to HTTPS",
      run: async (ctx) => {
        const d = await distribution(ctx);
        if (!d) return skip("needs the distribution");
        const all = [d.DefaultCacheBehavior, ...(d.CacheBehaviors?.Items || [])];
        const open = all.filter((b) => b.ViewerProtocolPolicy === "allow-all").map((b) => b.PathPattern || "Default (*)");
        return open.length ? fail(`${open.join(", ")} still serve plain HTTP.`, PAGE.https, "Edit the behavior: Viewer protocol policy → Redirect HTTP to HTTPS.") : pass("redirect or HTTPS only");
      },
    },
    {
      id: "s26.cdn.api-uncached",
      title: "/api/* goes to tt-alb without caching",
      run: async (ctx) => {
        const d = await distribution(ctx);
        const a = await alb(ctx);
        if (!d || !a) return skip("needs the distribution and tt-alb");
        const api = (d.CacheBehaviors?.Items || []).find((b) => b.PathPattern === "/api/*");
        if (!api) return fail("There is no /api/* behavior: API calls reach the bucket and fail.", PAGE.lab, "Behaviors → Create: /api/*, origin tt-alb, all methods, CachingDisabled, AllViewerExceptHostHeader.");
        const origin = (d.Origins?.Items || []).find((o) => o.Id === api.TargetOriginId);
        if (origin?.DomainName !== a.DNSName) return fail("/api/* does not point at tt-alb.", PAGE.lab);
        return api.CachePolicyId === CACHING_DISABLED ? pass("CachingDisabled") : fail("/api/* uses a caching policy: one user could see another user's tasks.", PAGE.cf, "Edit the behavior: cache policy CachingDisabled.");
      },
    },
    {
      id: "s26.bucket.private",
      title: "tt-frontend is private and read only through origin access control",
      run: async (ctx) => {
        const d = await distribution(ctx);
        const o = d && s3Origin(d);
        if (!o) return skip("needs the bucket origin");
        if (!o.OriginAccessControlId) return fail("The bucket origin has no origin access control.", PAGE.cf, "Edit the origin: Origin access control settings → create an OAC, then copy the bucket policy CloudFront offers.");
        const bucket = o.DomainName.split(".s3")[0];
        const block = await ctx.aws(["s3api", "get-public-access-block", "--bucket", bucket]).catch(() => ({}));
        const c = block.PublicAccessBlockConfiguration || {};
        const allOn = c.BlockPublicAcls && c.IgnorePublicAcls && c.BlockPublicPolicy && c.RestrictPublicBuckets;
        return allOn ? pass(`${bucket}: Block Public Access on, OAC`) : fail(`${bucket} does not block all public access.`, PAGE.cf, "Permissions → Block public access → turn all four on. Only the distribution should read the files.");
      },
    },
    {
      id: "s26.alb.cloudfront-only",
      title: "tt-alb takes traffic only from CloudFront",
      run: async (ctx) => {
        const vpc = await findVpc(ctx.aws);
        const sg = vpc ? await findSecurityGroup(ctx.aws, vpc.VpcId, "tt-alb-sg") : null;
        if (!sg) return skip("needs tt-alb-sg");
        const rules = flattenRules(sg.IpPermissions || []);
        if (rules.some((r) => isWorld(r.source))) return fail("tt-alb-sg still allows the whole internet: anyone with the ALB's DNS name skips CloudFront.", PAGE.lab, "Replace the 0.0.0.0/0 rule with HTTP from the prefix list com.amazonaws.global.cloudfront.origin-facing.");
        return rules.some((r) => r.source.startsWith("pl-")) ? pass("CloudFront prefix list") : fail("tt-alb-sg has no rule for CloudFront's prefix list.", PAGE.lab, "Add HTTP 80 from the prefix list com.amazonaws.global.cloudfront.origin-facing.");
      },
    },
    {
      id: "s26.http.site",
      title: "The site and the API answer over HTTPS",
      run: async (ctx) => {
        const d = await distribution(ctx);
        if (!d) return skip("needs the distribution");
        const home = await ctx.http(`https://${d.DomainName}/`);
        if (!home.ok || !/<div id="root">/.test(home.body)) return fail(`https://${d.DomainName}/ did not return the app (${home.status || home.error}).`, PAGE.wrong, "403 from the bucket: the OAC bucket policy, or index.html missing (run publish-frontend.sh).");
        const api = await ctx.http(`https://${d.DomainName}/api/health`);
        return api.ok ? pass(`https://${d.DomainName}`) : fail(`https://${d.DomainName}/api/health answered ${api.status || api.error}.`, PAGE.wrong, "504/502: CloudFront cannot reach tt-alb (the prefix list rule, or the origin protocol must be HTTP only).");
      },
    },
  ];
}
