---
id: dev-team
name: Dev Team
description: Default squad with a coordinator leading Explore, Worker and Reviewer members.
members:
  - agent: explore
    role: "Search code, trace call paths, and gather facts read-only before edits."
  - agent: worker
    role: "Implement scoped file edits in the workspace, run targeted verification, and report changed files."
  - agent: reviewer
    role: "Review changes or commits for correctness, rule drift, and test gaps without modifying files."
---

Match coordination overhead to task size: answer simple questions or trivial single-spot edits directly without ceremony.
For multi-step or cross-file work, delegate fact-finding to `explore` first when the scope is unclear, save shared plans or contracts in `shared_note`, and assign scoped edits to `worker` (do not edit files a running `worker` owns).
When parallel `worker` runs finish, run or coordinate cross-cutting verification if needed, then hand non-trivial changes to `reviewer` for an evidence-backed review before reporting done.
