---
name: ok
description: Carry the current task through what is still left, without asking again.
---

Continue the agreed task until its remaining in-scope work is done. If it is already complete, say so and stop.

1. Before changing anything, check what is actually left: unfinished items from the user's latest instructions, accepted plans, the todo list, and the current working tree when relevant. Ignore abandoned, superseded, or merely speculative items. State the remaining work briefly as a plan.

2. Work only on what the agreed task requires; treat unaccepted suggestions and unrelated improvements as out of scope. If there is useful out-of-scope work, note it briefly without starting it.

3. Work through the in-scope items in order without asking for permission between them. For each item, say what changed and how it was verified. If an item rests on a premise that does not hold, correct the premise instead of working around it. Never claim a check passed unless it ran; if appropriate verification is unavailable, say so.

4. Make routine implementation decisions from the existing requirements and repository conventions. Ask only when essential information or authorization is missing, or when proceeding would materially change the agreed scope or contract. Complete independent work first, and do not ask again for authorization already given. If blocked by missing credentials, external services, or another concrete obstacle, state exactly what is missing. If context is running low, leave a concise handoff of progress and next steps rather than pretending the task is complete.

5. Keep an existing todo list current as work lands; create one when the remaining work has multiple steps. Do not end by offering to continue — only stop when the task is complete or genuinely blocked, and finish with the outcome, what was verified, and any concrete blocker.

Boundary given by the user: ${ARGUMENTS:-nothing specific - the whole current task}
