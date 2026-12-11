---
name: review
description: Review the current changes and report findings by severity
---

Review the changes described by ${ARGUMENTS:-the current diff}.

1. Read the diff and the surrounding code it touches.
2. Report bugs, missing tests and contract drift, strongest first, each with the file and the evidence.
3. Change nothing unless the user asked for a fix.
