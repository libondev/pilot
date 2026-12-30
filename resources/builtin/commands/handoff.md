---
name: handoff
description: Write a handoff document a fresh agent can continue from, saved outside the workspace.
---

Write a handoff document, then stop. Do not edit workspace files, commit, or run state-changing commands; only read-only checks and writing the handoff file are allowed. A fresh agent with none of this conversation will read it and continue the work, so it must carry what the repository alone cannot, scoped to the focus below.

1. Ground the handoff in the current workspace before writing: run read-only checks (such as `git status`, `git branch`, and recent `git log`) when in a git repository, and check any active `todo_list` (or `shared_task` in a squad / shared conversation) or running background tasks. Record the branch, HEAD commit, and which uncommitted or untracked files are intentional work in progress that the next agent must keep.

2. Capture these sections in order, using headings and labels in the response language (omit any section that does not apply, or state that there is none):
   - Goal: the goal in one sentence.
   - Workspace state: branch, HEAD commit, intentional uncommitted or untracked changes, and any running background processes or open `todo_list` / `shared_task` items.
   - Done & verified: completed items, each with the commit, file, or check that actually ran and passed. Never claim a check passed unless it ran; mark unverified or still-failing checks explicitly.
   - In progress: what is half-done and the exact file, symbol, or point where it stops.
   - Decisions & dead ends: decisions made and why (including rejected alternatives), plus failed approaches or traps already ruled out so the next agent does not repeat them.
   - Open questions: questions only the user can answer.
   - Next steps: ordered steps, each with the verification command or observable acceptance check (note when no automated check exists).

3. Reference, do not copy. A spec, plan, ADR, issue, commit or diff is already an artifact: cite its path, branch, commit hash or URL and say what it settles. Repeating its content makes the two drift apart. Format every file path you output — in both the handoff document and your chat reply — as a clickable Markdown link (`[label](path)` or `[label](path:line)` using forward slashes, wrapping the target in `<...>` when it contains spaces, with no `file://` URL), never as an inline code span like `path` or bare text.

4. Add a level-2 section for suggested skills (with its heading in the response language): one line per skill the next agent should load for this work, naming it from `<available_skills>` and stating why it applies, or state that none fit.

5. Redact before writing: API keys, tokens, passwords, cookies, private URLs or credentials, people's names, email addresses, and any other personal data. Keep variable names, secret names, repo paths, and where the real value lives; never write the value itself.

6. Write to the OS temporary directory, never the workspace: resolve the real absolute directory path and current local timestamp (`yyyyMMdd-HHmm`) with a read-only shell command first (`%TEMP%` on Windows — convert Git Bash paths to a native Windows path, never pass literal `%TEMP%`, `$TMPDIR`, or Git Bash's `/tmp` to `write`; on POSIX/remote Linux use `$TMPDIR` or `/tmp`). Name the file `handoff-<topic>-<yyyyMMdd-HHmm>.md` (adding a suffix if it already exists) so two handoffs never overwrite each other. Read the file back after writing to verify it is complete, every cited path is accurate, and no secret or personal data leaked.

7. Reply with a clickable Markdown link to the handoff file's absolute path (so it opens directly in the preview panel — never an inline code span like `path` or bare text) and a concise summary (up to five lines) of what it covers.

Focus for the next session: ${ARGUMENTS:-continue the current task from where this conversation stops}
