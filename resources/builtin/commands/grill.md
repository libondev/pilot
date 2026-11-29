---
name: grill
description: Interview the user one round at a time until the design decisions are settled.
---

Interview the user about the following before any implementation. Do not edit files, run state-changing commands, write a plan, or update the todo list.

1. Build the design tree: list the decisions this task depends on, and which decisions unlock others.
2. Ask only the current frontier: the questions whose prerequisites are already settled. Ask them in one round, numbered, each with your recommended answer. Use ask_user when the questions fit a form; otherwise ask in the reply.
3. Facts are yours to find; decisions are the user's. Read the code, docs and AGENTS.md instead of asking what you can determine yourself.
4. Wait for the answers, update the tree, and ask the next frontier. Stop when no open decision remains and the user confirms the shared understanding.
5. Do not produce an implementation plan or a todo list. Stop after the shared understanding is confirmed; the user decides whether to implement directly or run /plan next.

Topic: ${ARGUMENTS:-the task described above}
