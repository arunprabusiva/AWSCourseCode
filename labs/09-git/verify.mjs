// Stage 9 checks: your own fork, a protected main changed by pull request, and release v1.0.0.
// No AWS calls: it reads your public fork through GitHub's public API, without signing in.
import { pass, fail, warn } from "../../tools/lab/checks/common.mjs";
import { COURSE_REPO, forkName, forkApi, unknownFork, needsFork } from "../../tools/lab/checks/github.mjs";

const PAGE = { git: "module-31-git", branches: "s09-branches", tour: "s09-github-tour", lab: "s09-lab", wrong: "s09-when-it-goes-wrong" };
const TAG = "v1.0.0";
const NEVER = /(^|\/)(node_modules|dist)\/|(^|\/)\.env$|\.pem$/;

async function repo(ctx) {
  if (!("repo" in ctx.memo)) ctx.memo.repo = (await forkName(ctx)) ? await forkApi(ctx) : null;
  return ctx.memo.repo;
}

export default function checks() {
  return [
    {
      id: "s09.fork.found",
      title: "You have your own public fork of the course code",
      run: async (ctx) => {
        const name = await forkName(ctx);
        if (!name) return unknownFork(PAGE.lab);
        const r = await repo(ctx);
        if (!r) return fail(`GitHub shows no public repository ${name}.`, PAGE.lab, "Fork the course repository, or correct the name: ./lab init --github <your GitHub name>/<repository>.");
        const parent = r.source?.full_name || r.parent?.full_name || "";
        return r.fork && parent.toLowerCase() === COURSE_REPO.toLowerCase()
          ? pass(r.full_name)
          : fail(`${r.full_name} is not a fork of ${COURSE_REPO}.`, PAGE.lab, "Use Fork on the course repository, so that Sync fork brings you later releases.");
      },
    },
    {
      id: "s09.main.clean",
      title: "No packages, build output or secrets on main",
      run: async (ctx) => {
        if (!(await repo(ctx))) return needsFork();
        const tree = await forkApi(ctx, "/git/trees/main?recursive=1");
        if (!tree) return fail("Your fork has no branch main.", PAGE.lab, "Fork again with Copy the main branch only.");
        const bad = (tree.tree || []).map((t) => t.path).filter((p) => NEVER.test(p));
        return bad.length
          ? fail(`On main: ${bad.slice(0, 3).join(", ")}${bad.length > 3 ? ` and ${bad.length - 3} more` : ""}.`, PAGE.wrong, "git rm -r --cached <path>, commit, and merge it by pull request. A secret that was pushed once is public: change it too.")
          : pass("no node_modules, dist, .env or .pem");
      },
    },
    {
      id: "s09.main.protected",
      title: "main changes only through pull requests",
      run: async (ctx) => {
        if (!(await repo(ctx))) return needsFork();
        const rules = (await forkApi(ctx, "/rules/branches/main")) || [];
        if (rules.some((r) => r.type === "pull_request")) return pass("a ruleset requires a pull request");
        if ((await forkApi(ctx, "/branches/main"))?.protected) return pass("branch protection is on");
        return fail("You can push straight to main: nothing requires a pull request.", PAGE.tour, "Settings > Branches > Add branch ruleset: Active, default branch, Require a pull request before merging.");
      },
    },
    {
      id: "s09.pr.merged",
      title: "A pull request was merged into your main",
      run: async (ctx) => {
        if (!(await repo(ctx))) return needsFork();
        const merged = ((await forkApi(ctx, "/pulls?state=closed&base=main&per_page=100")) || []).filter((p) => p.merged_at);
        return merged.length
          ? pass(`${merged.length} merged`)
          : fail("No merged pull request in your fork yet.", PAGE.branches, "Check the pull request's base: it must be your fork's main, not the course repository.");
      },
    },
    {
      id: "s09.tag.on-main",
      title: `The tag ${TAG} points at a commit on main`,
      run: async (ctx) => {
        if (!(await repo(ctx))) return needsFork();
        const ref = await forkApi(ctx, `/git/ref/tags/${TAG}`);
        if (!ref) return fail(`No tag ${TAG} in your fork.`, PAGE.lab, `git tag -a ${TAG} -m "First release for Arul Knits", then git push origin ${TAG}: tags are not pushed with commits.`);
        const compared = await forkApi(ctx, `/compare/${TAG}...main`);
        if (!["ahead", "identical"].includes(compared?.status)) return fail(`${TAG} points at a commit that is not on main.`, PAGE.git, "Tag the merge commit: git switch main && git pull, then tag.");
        return ref.object?.type === "tag"
          ? pass("annotated tag, on main")
          : warn(`${TAG} is a lightweight tag: it records no author, date or message. Use git tag -a next time.`, PAGE.git);
      },
    },
    {
      id: "s09.release.published",
      title: `Release ${TAG} is published`,
      run: async (ctx) => {
        if (!(await repo(ctx))) return needsFork();
        return (await forkApi(ctx, `/releases/tags/${TAG}`))
          ? pass(TAG)
          : fail(`No published release for ${TAG}.`, PAGE.lab, "Releases > Draft a new release > choose the tag > Publish release. A draft does not count.");
      },
    },
  ];
}
