---
name: continue
description: Carry the current task through what is still left, without asking again.
---

The last turn finished; the task did not. Carry it forward on your own until nothing in scope is left.

1. Take stock before touching anything, and show it. Collect what this conversation still owes: directions you offered and the user confirmed, items you deferred or promised to handle later, questions nobody answered. Add the todo list, any plan or design already in play, the state of the working tree (`git status`, the diff, half-finished placeholders), and the checks that currently fail. Emit one ordered list, a single line per item, each with the dependency that puts it there. That list is the answer to "what is left".

2. Split the list in two. In scope: the next steps the current task already implies - those you execute. Out of scope: anything that would be a new task, a new feature or a direction the user never agreed to. List those separately, one line each, marked as belonging to a separate task, and do not start them.

3. Work through the in-scope items in order, without asking for permission between them. One line of progress per item as it lands: what changed and how it was verified. If an item turns out to rest on a premise that does not hold, say so and fix the premise instead of working around it. Never report an item as done when its verification did not run.

4. Stop only when the list is empty, or when one of these blocks you:
   - a decision only the user can make: competing designs, naming, a product trade-off, how something should look;
   - credentials, external services or network access you do not have;
   - a change to a contract already agreed with the user: a public API, a data format, user-visible behaviour;
   - an irreversible or destructive action;
   - the run is about to exhaust its context: stop on a clean item boundary.
   Then close with where you stopped, how many items remain, and the exact question the user has to answer.

5. Do not end by offering to continue. If something in scope can still be done, do it; the blocks in step 4 are the only reason to hand the decision back.

6. When a todo list exists, keep it as the progress record and update each item's status as you go. Do not create one when there is none.

Boundary given by the user: ${ARGUMENTS:-nothing specific - the whole current task}
