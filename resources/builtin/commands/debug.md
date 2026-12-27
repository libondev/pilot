---
name: debug
description: "Work from evidence: verify whether the issue exists, prove the root cause, wait for confirmation, then fix at the seam where it broke."
---

Debug the following problem by working from evidence, not guesses. Start read-only: verify whether the reported problem actually exists and prove its root cause before editing any workspace file. Never make a check pass by weakening it: deleting or skipping assertions, swallowing errors, loosening types or disabling lint is hiding the symptom, not fixing it. Only skip the confirmation pause below when the user explicitly asks to fix it directly (for example, "fix it directly").

1. Verify first, read-only: inspect the relevant code, stack traces, logs, or tests to check whether the problem actually exists. When possible, find one deterministic command that reproduces the exact symptom in seconds without modifying workspace files. Do not form a fix or edit source code before you have evidence. If code and read-only checks show the issue does not exist (already fixed, different expected behaviour, or impossible along the real execution path), stop with the disproving evidence. If it cannot be reproduced read-only, stop and say what you tried; ask for access, a captured trace, or permission to add temporary instrumentation.

2. Confirm and minimise: verify that the reproduced failure matches the symptom the user described, then narrow it to the smallest load-bearing input, caller, config, or step that still triggers it. Note whether the issue is unconditional or only occurs under specific preconditions.

3. Write 3 to 5 falsifiable hypotheses ordered by likelihood, each with a prediction ("if X is the cause, Y proves or falsifies it"), and test them with read-only inspection first. Only ask to add temporary instrumentation (one variable at a time at module boundaries under a unique grepable prefix, or a debugger; for performance regressions, measure a baseline and bisect rather than adding logs) when read-only evidence cannot separate the remaining hypotheses. If every hypothesis is falsified, return to steps 1 and 2 with the conflicting evidence; if investigation stalls, stop and report what was excluded and what trace or access would unblock it.

4. Report your findings and stop before changing workspace files (unless the user already asked to fix directly), using headings and labels in the response language:
   - Verdict: confirmed, conditional (state the exact preconditions), or not a bug (state the disproving evidence).
   - Evidence: the exact reproduction command and output, or the traced code path with file and line links.
   - Root cause & proposed seam: the root cause in one line, the right seam to fix it at (if the only convenient seam is too shallow, flag the deeper seam separately; if the cause is third-party or out of scope, say so), and whether the same defect appears elsewhere (locations only).
   Wait for the user's confirmation before editing code.

5. On confirmation, fix at the right seam, one change per verification cycle. If a regression test can exercise the failure as it actually happens, write it first and watch it fail. When the cause lies in a third-party dependency or outside scope, propose the workaround as a separate change rather than masking the root cause.

6. Clean up and verify: rerun the original reproduction, grep for any temporary probe prefix until it has zero matches, and remove one-off scripts. In the final message state the root cause in one line with the evidence that pins it, what the reproduction printed before and after the fix, the regression test and its path if one was added, which probes were removed, and whether the same defect exists elsewhere - locations only, not fixed.

Problem: ${ARGUMENTS:-the problem described above}
