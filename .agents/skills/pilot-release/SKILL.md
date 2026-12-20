---
name: pilot-release
description: Cut a Pilot release by squashing dev onto main, tagging v<version> and letting GitHub build the installers. Use when asked to release, publish or ship a version, bump the version, or squash dev into main.
---

# Pilot release

A release is one squash commit on `main` plus an annotated `v<version>` tag. Pushing the tag runs `.github/workflows/release.yml`, which builds Windows, Linux and both macOS arches and publishes the assets to GitHub Releases. `dev` keeps its own history; the squash commit is what ships.

## Branch model

`dev` is the only source of truth; `main` is only ever a release snapshot. The flow is one-way:

```
dev --bump--> dev --merge --squash--> main --tag--> release
```

- **Never merge `main` into `dev`.** The trees are identical after every release, so there is nothing to bring back; and the squash rewrote the SHAs, so a merge replays the whole dev delta onto dev and conflicts on hundreds of files.
- To move something from `main` to `dev` (a CI fix made directly on `main`), `git cherry-pick <sha>` it. Never merge.
- Invariant after every release: `git diff --quiet main dev` prints nothing.

If a `main` merge is already in progress or the branches must be reconciled once:

```sh
git merge --abort
git switch dev
git diff --quiet main dev && echo "dev == main, nothing to sync"
git merge -s ours main -m "chore: sync main into dev (no content change)"
```

`-s ours` records the merge and keeps `dev`'s tree, so the next squash carries only new work. Skip it while `main` stays one-way.

## 1. Park the local pxd link

`package.json` often points at a sibling checkout while pxd is developed. It must not enter the release, or the workflow's dependency check fails on every runner.

```sh
git switch dev
git status        # only the pxd link and vite.config.ts should be dirty
git stash push -m "local pxd link" -- package.json vite.config.ts
```

## 2. Bump the version on dev

The version has to live on `dev`; a bump made only on `main` is reverted by the next squash.

```sh
pnpm version --no-git-tag-version minor    # patch / minor / major; writes package.json only
git add package.json
git commit -m "chore: release 0.1.0"
```

`--no-git-tag-version` matters: the tag belongs on the squash commit in `main`, never on a dev commit.

## 3. Squash onto main

```sh
git switch main
git pull --ff-only
git merge --squash dev
git diff --cached --quiet dev && echo "tree matches dev"
git commit -F - <<'EOF'
feat: Pilot 0.1.0

<what this release adds, in English>
EOF
```

- `Already up to date` means `dev` has nothing new since the last release; stop.
- If the tree check prints nothing, the squash picked up something `dev` does not have. Compare with `git diff --cached dev` before committing.
- Subject is always `feat: Pilot <version>`; the released tree is the whole app, not a fix.

### Commit message

The squash commit is the release's changelog: its body is published verbatim as the GitHub release notes, so it is written as Markdown, in English — always, whatever language the conversation uses.

- Subject: `feat: Pilot <version>`.
- First paragraph: one sentence on what the release is.
- Then `### New` and `### Changed`, one bullet each per user-visible feature or area that moved. Group by what a user gets, not by commit, file or branch.
- Aim for 8-12 bullets. Skip `chore: wip` history, internal renames with no user effect, and anything already described by a neighbouring bullet.
- Add a trailing note only for a real exception: a skipped platform, a known limitation, a branch reconciliation done for this release.
- Keep it accurate against `git diff --stat main dev`: a feature the release does not contain must not appear.

`release.yml` drops the subject line and pushes the rest with `gh release edit --notes-file`, on every platform leg, so a re-run job also restores the notes. Editing the notes on GitHub by hand is lost at the next release.

## 4. Tag and publish

```sh
git tag -a v0.1.0 -m "v0.1.0"
git push origin main v0.1.0
```

Don't watch or poll the `Release` workflow: pushing the tag is the last blocking step, and the run continues in the background. Two guards stop it before building: the tag must be `v` plus `package.json.version`, and no dependency may use `link:` or `file:`.

When it finishes, the release page carries the installers and the notes taken from the squash commit; check the page only if asked or when you come back to it.

## 5. Back to development

```sh
git switch dev
git stash pop
```

## When it goes wrong

- **Wrong content shipped:** fix it on `dev`, then delete the tag and the GitHub release (`git push origin :refs/tags/v0.1.0`, `git tag -d v0.1.0`) and repeat steps 3-4 with the same version.
- **Tag behind `main`:** commits pushed to `main` after the tag are left out of the release. With no GitHub release published yet, delete the tag, retag the `main` tip (`git tag -a v0.1.0 -m "v0.1.0" <sha>`), push it; otherwise delete the release too.
- **Dispatch fails "This ref is branch main":** `workflow_dispatch` runs on a branch, and the ref guard wants a tag. Dispatch on the tag (`gh workflow run release.yml --ref v0.1.0`, or pick it under the Tags tab of "Use workflow from") or re-push the tag.
- **`git merge main` on `dev` conflicts everywhere:** wrong operation, not a bad merge; see Branch model.
- **One runner failed:** re-run that job. It replaces the asset with the same name, so the release stays complete.
- **Never commit to `main` except the squash commit** and small CI fixes; anything else turns up as a diff in the next squash.
