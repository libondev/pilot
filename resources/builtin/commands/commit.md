---
name: commit
description: Commit the current changes with a generated message
---

Commit the current changes:

- look at the working tree first (git status, git diff);
- read the repository's recent history (git log --oneline -20) and follow the commit-message style it shows: prefix, scope, casing and language;
- if the history cannot be read or shows no consistent style, use Conventional Commits (<type>(<scope>): <summary>);
- stage only the files that belong to the change, then commit.

The commit message: ${ARGUMENTS:-write it yourself, following the style of the recent history}
