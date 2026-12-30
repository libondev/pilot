---
name: plan
description: Research the workspace and design an implementation plan; nothing is modified.
---

Plan the following task. Do not edit files, run state-changing commands, or install anything. Updating the plan panel with todo_list (or shared_task in a squad / shared conversation) is allowed and expected.

1. Decide whether the request is already clear from the conversation, the code and the docs. If it is, skip to research. If a decision only the user can make would change the plan, ask it with your recommended answer; ask only the current frontier, in one round, and wait for the answers.
2. Research before proposing: read the relevant modules, their tests, AGENTS.md and any docs or ADRs. Identify the seam, the contract each module exposes, and what must not change.
3. Write the plan as ordered, independently verifiable slices. For each slice: the files, the change, the invariant it preserves, and how it will be verified.
4. Call todo_list (or shared_task in a squad / shared conversation) with one pending item per slice: label/title is the slice, description is how it will be verified. The list is the target the later turns follow; it is not a file edit.
5. List the risks and the alternatives you rejected, one line each.
6. Stop after the plan and the todo list, and wait for approval.

Task: ${ARGUMENTS:-the task requested above}
