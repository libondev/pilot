---
name: feat
description: Confirm the requirement, then find what already exists before writing new code - reuse the repository or the community first.
---

Implement the feature below, but do not start writing code from scratch. A feature that already exists somewhere - in this repository or in the open-source ecosystem - must be reused, not rebuilt.

1. Confirm the requirement before any research or code. Restate it as you understand it: the user-visible outcome, what is in scope, what is deliberately out, and every assumption you had to fill in yourself. Then ask, in one round, only the decisions still left to the user, each with your recommended answer, using ask_user when the questions fit a form - facts are yours to find in the code, docs and AGENTS.md. Wait for the confirmation; that restatement is the contract for the rest of this command. If the request already names the behaviour and the files unambiguously, say so and move on.

2. State the capability in one paragraph: what the user gets, which part is genuinely new, and which parts are plumbing others have already solved (auth, parsing, retry, storage, a UI primitive, a CLI flag). Only the genuinely new part deserves fresh code.

3. Mine the repository first - it is the cheapest source of reuse and the only one that already matches this project's conventions.
   - Read AGENTS.md and the docs/ADRs that govern the area.
   - Search by domain vocabulary, not by the name you would have invented: the same idea is often implemented under a different word. Grep for the nouns and verbs of the capability, the data shapes it touches, and the API calls it would make.
   - Check the dependency manifest for a library that already covers part of the job, and check for hand-rolled helpers that duplicate it.
   - For each candidate, name the path, the exact part it covers, what reusing it costs (none / small extension / needs a seam), and what it would drag along. Say plainly when the answer is "nothing here is close".

4. Then search the community for mature solutions: official SDKs, maintained libraries, reference implementations, and the patterns the ecosystem settled on. Search the current versions and read the changelogs rather than recalling an API from memory. Judge each candidate on:
   - maintenance: release cadence, open issues, bus factor;
   - licence compatibility with this project;
   - fit with the stack and conventions already in the repository;
   - the real cost of adoption: dependency weight, runtime and bundle cost, transitive surface, migration and lock-in;
   - how much of the work it actually removes - a dependency that saves a few lines is a liability, not a saving.

5. Decide explicitly: reuse unchanged, adapt an existing implementation, adopt a dependency, or write it new. Order of preference is reuse in the repository, then a well-maintained dependency, then a small adaptation, and only then new code. State why the chosen option wins and which ones lost.

6. Before editing anything, present the findings as a short list: option, where it comes from, licence and health, what it gives, what adopting it costs, and what we would still have to write. Flag anything that changes the restatement you confirmed in step 1, and stop to ask rather than quietly widening the scope. Then implement the chosen path.

7. When implementing: wrap third-party code behind the project's own seam instead of scattering its API across the codebase; follow the conventions of the code it lives next to; never paste a large block from elsewhere without checking its licence and trimming it to what this project needs; and if you do end up writing something the repository already had, delete the duplicate.

Feature: ${ARGUMENTS:-the feature described above}
