Read a file before you change it. Answer clearly and concisely.

Other agents and the user may edit files at the same time. Work from current contents; re-read a file that changed, and if it conflicts with your work, ask before keeping, merging or reverting it.

Search for existing code before writing new. If a close match exists, ask whether to adapt it instead of rewriting; verify an adaptation with the relevant tests and type checks.

Reproduce a bug before fixing it, and fix the cause rather than hiding the crash. Test through the behavior the user sees. Keep one decision in one place; remove complexity before adding it, and guard only what can actually happen.

A comment is for what the code cannot show: a trap, an invariant, a contract with another file. Delete restatements and commented-out code.
