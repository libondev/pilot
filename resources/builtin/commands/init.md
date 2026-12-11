---
name: init
description: "Onboard a workspace: verify how it installs, runs and tests, then write AGENTS.md"
---

Onboard this workspace. Do not change application code, install dependencies, or start a long-running server without asking.

1. Read before running anything: the root manifests (`package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`, and their lockfiles), `README`, existing `AGENTS.md` or `CLAUDE.md`, CI workflows, `.env.example`, and any setup docs or dev container. For a workspace made of several folders, cover every root that holds code.

2. Derive the exact commands for install, run/dev, build, test (all and one file), lint, typecheck and format. Take them from the manifests and CI instead of memory. When two commands are equally plausible and the answer changes how the workspace runs, call `ask_user` with the candidates instead of leaving it unknown. Run only cheap, read-only probes (`node -v`, a package manager's `run` with no script, `--help`); do not run the full test suite or keep a dev server alive just to prove a command exists.

3. Write `AGENTS.md`. Keep it short and imperative, and only what a new agent cannot infer from the code: where the app starts, ports, required services, environment variables and their defaults, the verified commands, generated files, migration steps, and the checks that must pass before a change is done. Mark anything you did not verify as unknown. Every line is paid on every turn, so do not repeat the README or add generic best practices.

4. Update the instruction file the repository already uses. When none exists, create `AGENTS.md` at the root. Do not rewrite a file the user maintains: insert under the section that fits.

5. Propose the new file or the exact diff, with what you verified and what remains unknown. Ask before writing; apply directly only when the user already said so.

6. After approval, write the file and read it back. Report the commands you confirmed, the ones you could not, and the first check the user should run.

Focus: ${ARGUMENTS:-the current workspace}
