---
name: handoff
description: Write a handoff document a fresh agent can continue from, saved outside the workspace.
---

Write a handoff document, then stop. A fresh agent with none of this conversation reads it and continues the work, so it has to carry what the repository alone cannot.

1. Capture, in this order: the goal in one sentence; what is done, each item with the commit, file or test that shows it; what is half-done and exactly where it stops; the decisions made and why, including the alternatives that were rejected; the questions only the user can answer; the next steps in order, each with the command that verifies it.
2. Reference, do not copy. A spec, plan, ADR, issue, commit or diff is already an artifact: cite its path, branch, commit hash or URL and say what it settles. Repeating its content makes the two drift apart.
3. Add a `## Suggested skills` section: one line per skill the next agent should load for this work, naming it from `<available_skills>`, its path, and why it applies. Write `none` when no skill fits.
4. Redact before writing: API keys, tokens, passwords, cookies, private URLs, names, email addresses and any other personal data. Keep the name of the variable or secret and where the real value lives; never the value itself.
5. Write to the OS temporary directory, never the workspace: `%TEMP%` on Windows, else `$TMPDIR`, else `/tmp`. Name it `handoff-<topic>-<yyyyMMdd-HHmm>.md` so two handoffs cannot overwrite each other. Read the file back after writing.
6. Reply with its absolute path and a five-line summary of what it covers. Change nothing else in the workspace.

Focus for the next session: ${ARGUMENTS:-continue the current task from where this conversation stops}
