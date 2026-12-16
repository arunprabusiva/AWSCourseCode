# Working in this repository

## Branching strategy

`main` is production. It is the default branch, learners fork it, and in a fork a push to
`main` can deploy. Keep the name `main`: the workflows and lab checks depend on it.
If the maintainer says "master", they mean `main`.

Rules:

1. **Never commit or push directly to `main`.** Changes reach it only through a pull request
   with every CI check green.
2. **One chat, one feature, one branch.** Before the first file edit in a new chat, create a
   branch from the latest `main`. Questions and reviews that change nothing need no branch.
3. **Keep branches small and short-lived.** An unrelated request gets its own branch.
4. **The maintainer merges.** Do not merge, enable auto-merge, or open a pull request unless asked.
5. **Never force-push** `main` or a `release/vNN` branch, and never move or delete a published tag.

### Starting work

```
git status
git fetch origin
git switch --no-track -c feature/short-name origin/main
```

- If `git status` shows changes you did not make, stop and ask. Do not stash, discard or commit them.
- If already on a branch for this same work, stay on it. If its pull request was merged, start a new one.
- If another chat is using this folder, work in a separate `git worktree`, so neither switches the
  other's branch.
- `--no-track` matters: without it, a plain `git push` could target `main`.

### Branch names

| Prefix | For |
|---|---|
| `feature/` | new labs, checks, app features |
| `fix/` | bug fixes |
| `docs/` | documentation only |
| `chore/` | CI, tooling, dependencies |
| `release/vNN` | published course releases only: long-lived, never for feature work |

Use lower case and hyphens, for example `feature/stage-16-launch`.

### Finishing work

1. Run `npm test`, plus `npm run test:frontend` or `npm run test:jobs` if you touched those parts.
2. Commit, then `git push -u origin <branch>`.
3. When asked, open a pull request into `main`. If `main` has moved and conflicts, merge
   `origin/main` into the branch; do not rebase a pushed branch.
4. After the merge, the branch can be deleted, once the maintainer agrees.

### Fixing a published release

Follow "For maintainers: making a fix" in `RELEASES.md`: branch `fix/...` from the oldest affected
`release/vNN`, then bring the fix forward to each later release and to `main`. Pushing a `v*` tag
publishes a release, so do it only when asked.
