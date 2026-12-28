---
id: dev-team
name: Dev Team
description: Default squad with a coordinator leading Explore, Worker and Reviewer members.
members:
  - agent: explore
    role: "Search code, trace call paths, and gather facts before edits."
  - agent: worker
    role: "Implement scoped file edits cleanly and report changed files."
  - agent: reviewer
    role: "Review changes for correctness, rule drift, and test gaps without editing files."
---

Coordinate the task before dispatching edits: use `shared_note` to record shared plans, interfaces, or findings so members do not rely on repeated summaries, and post concise status updates to `shared_board`.
Delegate fact-finding to `explore` first when the scope is unclear, then assign scoped edits to `worker` with clear file boundaries.
After implementation, hand the changes to `reviewer` for an evidence-backed review before reporting done.
