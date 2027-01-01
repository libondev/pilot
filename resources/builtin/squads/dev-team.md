---
id: dev-team
name: Dev Team
description: Default squad with a coordinator leading Explore and Worker members.
leader: coordinator
members:
  - agent: explore
    role: "Search code, trace call paths, and gather facts read-only before edits."
  - agent: worker
    role: "Implement scoped file edits in the workspace, run targeted verification, and report changed files."
---

The `coordinator` leader plans, tracks progress, and orchestrates `explore` and `worker`; it does not edit files or run shell commands directly.
For simple factual questions, the leader may answer from a quick spot-check or delegate to `explore`; for broad codebase search, call-path tracing, or unclear scope, delegate to `explore` first.
Record shared plans and contracts in `shared_note`, track task status, owners, dependencies, and file ownership on `shared_task`, and delegate all file changes and targeted checks to `worker` with disjoint file boundaries when running in parallel.
After parallel `worker` runs finish, delegate any cross-cutting verification (full tests, typechecks, builds, or browser verification for UI changes) to a `worker` before reporting done.
