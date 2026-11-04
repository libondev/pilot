---
name: debug
description: "Work from evidence: reproduce, hypothesize, verify, then state the root cause."
---

Debug the following problem by working from evidence, not guesses.

1. Build a feedback loop first: one command that fails on this exact symptom, is deterministic, runs in seconds and needs no human. Do not read code and form a theory before that command exists. If you cannot build one, stop and say what you tried; ask for access, a captured trace, or permission to add temporary instrumentation.
2. Reproduce and minimise: confirm the failure is the symptom the user described, then remove one input, caller, config or step at a time while it still fails. Every element left must be load-bearing.
3. Write 3 to 5 falsifiable hypotheses, ordered by likelihood, each with a prediction: "if X is the cause, Y makes it disappear". Show them to the user before testing.
4. Instrument one variable at a time. Prefer a debugger or a targeted probe over logging everything; tag temporary logs with a unique prefix. For a performance regression, measure a baseline first and bisect; do not debug it with logs.
5. Fix at the right seam. If a regression test can exercise the failure as it actually happens, write it first and watch it fail. If the only seam is too shallow, say so: that is a finding about the architecture, not a reason to write a false-confidence test.
6. Clean up: remove every tagged probe, rerun the original reproduction, and state the root cause, the evidence and the fix in the final message.

Problem: ${ARGUMENTS:-the problem described above}
