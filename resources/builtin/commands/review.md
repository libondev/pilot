---
name: review
description: Review the current changes with evidence, filtering noise and reporting findings by severity without modifying files.
---

Review the changes below and report only high-confidence, evidence-backed findings. Do not edit workspace files, commit, or run state-changing commands unless the user explicitly asked for fixes; only read-only inspection and writing the review report file outside the workspace are allowed. If no real issues exist, say so plainly instead of inventing feedback.

1. Establish scope first. If the target below names commits, a branch range, a PR, or specific files, review that scope. Otherwise inspect uncommitted changes (staged, unstaged, and relevant untracked files); if the working tree is clean, fall back to the commits on the current branch relative to the default branch. If there are no changes to review, say so and stop.

2. Read the surrounding context and repository rules before judging the diff: read full functions, key callers, and related tests around touched lines, plus any `AGENTS.md`, `REVIEW.md`, or `CLAUDE.md` governing the area.

3. Audit the changes across five dimensions:
   - **Correctness & regressions**: boundary conditions, null or empty paths, state inconsistencies, ordering or concurrency bugs, and unintended behaviour changes.
   - **Error handling & silent failures**: swallowed exceptions, empty `catch` blocks, fallbacks that mask failures as success, and leaked resources or listeners.
   - **Contract & rule drift**: mismatches across types, runtime checks, callers, docs, or explicit rules in `AGENTS.md` / `REVIEW.md`.
   - **Security & boundaries**: injection, auth or permission bypasses, unsafe path or command handling, and leaked secrets or personal data.
   - **Test & verification gaps**: changed behaviour or edge cases lacking coverage, or assertions weakened or skipped to make checks pass.

4. Verify every candidate against the actual code and cut noise. Report an issue only when you can trace a concrete failure path or cite an explicit rule it violates. Exclude pre-existing issues not introduced or worsened by this change, formatting or linter-catchable nits, pure style preferences, speculative edge cases with no realistic trigger, and unrelated refactors.

5. Report the outcome, writing all headings, verdict labels, severity levels, dimensions, and prose in the response language (keeping only code identifiers, file paths, and verbatim snippets as-is):
   - If no high-confidence issues remain (and the user did not explicitly ask for a report file), reply directly in chat with a clean ready verdict, reviewed scope, and any unverified checks or residual risks in a few concise lines. Do not write an empty HTML report.
   - Otherwise, write a self-contained single-file HTML report to the OS temporary directory, never the workspace: resolve the real absolute directory path and current local timestamp (`yyyyMMdd-HHmm`) with a read-only shell command first (`%TEMP%` on Windows — convert Git Bash paths to a native Windows path, never pass literal `%TEMP%`, `$TMPDIR`, or Git Bash's `/tmp` to `write`; on POSIX/remote Linux use `$TMPDIR` or `/tmp`). Name it `review-<topic>-<yyyyMMdd-HHmm>.html` (adding a suffix if it already exists).
   - Keep the HTML clean, compact, and fully self-contained (inline CSS and lightweight JS only, no external CDN/font/script URLs, supporting both light and dark themes via `prefers-color-scheme`, with all code and text properly HTML-escaped and any secrets/tokens/personal data redacted):
     - Header with the verdict (ready, ready with notes, or needs fixes), scope, files reviewed, severity counts (critical, warning, and note), and checks run or still unverified.
     - Interactive severity filter chips and collapsible finding cards sorted strongest first.
     - Each finding shows severity, dimension, file path and line number, the exact failure path or violated rule, and the minimal fix direction (with a short code or diff snippet only when it clarifies the fix).
   - In chat, do not repeat the full report: reply with a clickable Markdown link to the HTML report's absolute path (so it opens directly in the preview panel), the one-line verdict with severity counts, and up to five bullet lines summarizing the top findings.

6. Stop after the report and wait for the user to choose what to fix, unless the target below explicitly asked to apply fixes.

Target: ${ARGUMENTS:-the current changes}
