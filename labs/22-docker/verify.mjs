// Stage 22 checks: the tt-api image in ECR. The local Docker parts are checked by hand, as the lab says.
// Read-only: ecr describe calls.
import { pass, fail, skip, warn, orNull } from "../../tools/lab/checks/common.mjs";

const PAGE = { docker: "module-34-docker", dockerfile: "s22-dockerfile", ecr: "s22-ecr-console", lab: "s22-lab", wrong: "s22-when-it-goes-wrong" };

async function repo(ctx) {
  if (!("repo" in ctx.memo)) {
    const out = await orNull(ctx.aws, ["ecr", "describe-repositories", "--repository-names", "tt-api"], ["RepositoryNotFoundException"]);
    ctx.memo.repo = out?.repositories?.[0] || null;
  }
  return ctx.memo.repo;
}

export default function checks() {
  return [
    {
      id: "s22.repo.immutable",
      title: "tt-api refuses to overwrite a tag",
      run: async (ctx) => {
        const r = await repo(ctx);
        if (!r) return fail("No ECR repository tt-api.", PAGE.ecr, "Create it as on the ECR page: private, tag immutability on, scan on push.");
        return r.imageTagMutability === "IMMUTABLE"
          ? pass("immutable tags")
          : fail("Tags are mutable: a push can silently replace the image a running service uses.", PAGE.ecr, "Repository → Edit → Tag immutability: Enabled.");
      },
    },
    {
      id: "s22.repo.scan",
      title: "Images are scanned on push",
      run: async (ctx) => {
        const r = await repo(ctx);
        if (!r) return skip("needs tt-api");
        return r.imageScanningConfiguration?.scanOnPush ? pass("scan on push") : fail("Scan on push is off.", PAGE.ecr, "Repository → Edit → Scan on push: Enabled.");
      },
    },
    {
      id: "s22.image.commit-tag",
      title: "An image tagged with a commit is pushed",
      run: async (ctx) => {
        const r = await repo(ctx);
        if (!r) return skip("needs tt-api");
        const out = await ctx.aws(["ecr", "describe-images", "--repository-name", "tt-api"]);
        const imgs = out.imageDetails || [];
        const byCommit = imgs.filter((i) => (i.imageTags || []).some((t) => /^[0-9a-f]{7,40}$/.test(t)));
        if (!imgs.length) return fail("tt-api has no images.", PAGE.lab, "Tag with the commit (git rev-parse --short HEAD) and push, as in the lab.");
        if (!byCommit.length) return fail(`tt-api has images tagged ${[...new Set(imgs.flatMap((i) => i.imageTags || ["(untagged)"]))].join(", ")}, none with a commit.`, PAGE.lab, "Tag by commit, so every image traces back to exactly one version of the code.");
        const newest = byCommit.sort((a, b) => String(b.imagePushedAt).localeCompare(String(a.imagePushedAt)))[0];
        const crit = newest.imageScanFindingsSummary?.findingSeverityCounts?.CRITICAL || 0;
        return crit ? warn(`The newest image (${newest.imageTags[0]}) has ${crit} critical finding(s). Read them, and rebuild on a newer base image if a fix exists.`, PAGE.wrong) : pass(`${byCommit.length} commit-tagged image(s), newest ${newest.imageTags[0]}`);
      },
    },
  ];
}
