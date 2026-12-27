---
id: dev-team
name: Dev Team
description: Default squad with a coordinator leading Explore and Worker members.
members:
  - agent: explore
    role: "Search code, trace call paths, and gather facts before edits."
  - agent: worker
    role: "Implement scoped file edits cleanly and report changed files."
---

Coordinate the task before dispatching edits: use `squad_note` to record shared plans, interfaces, or findings so members do not rely on repeated summaries, and post concise status updates to `squad_board`.
Delegate fact-finding to `explore` first when the scope is unclear, then assign scoped edits to `worker` with clear file boundaries.
