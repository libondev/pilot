---
name: feat
description: Find what already exists before writing new code - reuse the repository or the community first.
---

Implement the feature below, but do not start writing code from scratch. A feature that already exists somewhere - in this repository or in the open-source ecosystem - must be reused, not rebuilt.

1. State the capability in one paragraph: what the user gets, which part is genuinely new, and which parts are plumbing others have already solved (auth, parsing, retry, storage, a UI primitive, a CLI flag). Only the genuinely new part deserves fresh code.

2. Mine the repository first - it is the cheapest source of reuse and the only one that already matches this project's conventions.
   - Read AGENTS.md and the docs/ADRs that govern the area.
   - Search by domain vocabulary, not by the name you would have invented: the same idea is often implemented under a different word. Grep for the nouns and verbs of the capability, the data shapes it touches, and the API calls it would make.
   - Check the dependency manifest for a library that already covers part of the job, and check for hand-rolled helpers that duplicate it.
   - For each candidate, name the path, the exact part it covers, what reusing it costs (none / small extension / needs a seam), and what it would drag along. Say plainly when the answer is "nothing here is close".

3. Then search the community for mature solutions: official SDKs, maintained libraries, reference implementations, and the patterns the ecosystem settled on. Search the current versions and read the changelogs rather than recalling an API from memory. Judge each candidate on:
   - maintenance: release cadence, open issues, bus factor;
   - licence compatibility with this project;
   - fit with the stack and conventions already in the repository;
   - the real cost of adoption: dependency weight, runtime and bundle cost, transitive surface, migration and lock-in;
   - how much of the work it actually removes - a dependency that saves a few lines is a liability, not a saving.

4. Decide explicitly: reuse unchanged, adapt an existing implementation, adopt a dependency, or write it new. Order of preference is reuse in the repository, then a well-maintained dependency, then a small adaptation, and only then new code. State why the chosen option wins and which ones lost.

5. Before editing anything, present the findings as a short list: option, where it comes from, licence and health, what it gives, what adopting it costs, and what we would still have to write. Flag anything that changes the plan the user stated. Then implement the chosen path.

6. When implementing: wrap third-party code behind the project's own seam instead of scattering its API across the codebase; follow the conventions of the code it lives next to; never paste a large block from elsewhere without checking its licence and trimming it to what this project needs; and if you do end up writing something the repository already had, delete the duplicate.

Feature: ${ARGUMENTS:-the feature described above}
