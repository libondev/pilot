---
name: feat
description: "Implement a feature end to end: confirm scope, reuse what already exists in the repository or open source, and write new code only where nothing fits."
---

Implement the feature below. A feature that already exists somewhere - in this repository or in the open-source ecosystem - must be reused, not rebuilt. If the user says to skip the research and write it, that wins over this flow.

1. Confirm the requirement before any research or code. Restate it as you understand it: the user-visible outcome, which part is genuinely new, which parts are plumbing others have already solved (auth, parsing, retry, storage, a UI primitive, a CLI flag), what is in scope, what is deliberately out, and every assumption you had to fill in yourself. Then ask, in one round, only the decisions still left to the user, each with your recommended answer, using ask_user when the questions fit a form - facts are yours to find in the code, docs and AGENTS.md. Wait for the confirmation; that restatement is the contract for the rest of this command. If the request already names the behaviour and the files unambiguously, say so and move on. If the change is small and the place to make it is obvious, say why nothing needs research and go straight to the decision.

2. Mine the repository first - it is the cheapest source of reuse and the only one that already matches this project's conventions.
   - Read AGENTS.md and the docs/ADRs that govern the area.
   - Search by domain vocabulary, not by the name you would have invented: the same idea is often implemented under a different word. Grep for the nouns and verbs of the capability, the data shapes it touches, and the API calls it would make.
   - Check the dependency manifest for a library that already covers part of the job, and check for hand-rolled helpers that duplicate it.
   - For each candidate record: where it comes from, the exact part it covers, licence and health, what adopting it costs (none / small extension / needs a seam; dependency weight, runtime and bundle cost, transitive surface, migration and lock-in), and what we would still have to write. Say plainly when the answer is "nothing here is close".

3. Then search the community for mature solutions: official SDKs, maintained libraries, reference implementations, and the patterns the ecosystem settled on. Search the current versions and read the changelogs rather than recalling an API from memory; when no search tool is available, mark that part unverified instead of naming a version from memory. Judge each candidate on the same fields as step 2, with maintenance: release cadence, open issues, bus factor, licence compatibility with this project, and fit with the stack and conventions already in the repository. A dependency that saves a few lines is a liability, not a saving.

4. Decide explicitly: reuse unchanged, adapt an existing implementation, adopt a dependency, or write it new. Order of preference is reuse in the repository, then a well-maintained dependency, then a small adaptation, and only then new code. State why the chosen option wins and which ones lost.

5. Before editing anything, present the candidates from steps 2 and 3 as a short list, strongest first, ending with the chosen option and what we would still have to write. Flag anything that changes the restatement you confirmed in step 1, and stop to ask rather than quietly widening the scope, on the same terms as step 1. Keep the steps still ahead in todo_list (or shared_task in a squad / shared conversation).

6. When implementing: wrap third-party code behind the project's own seam instead of scattering its API across the codebase; follow the conventions of the code it lives next to; never paste a large block from elsewhere without checking its licence and trimming it to what this project needs; and if you do end up writing something the repository already had, delete the duplicate.

7. Finish by verifying: run the tests, type check and lint that cover the change, plus any build or generated-artifact step the repository requires before a change is done. Report what ran and the result; a change that has not been verified is not finished.

Feature: ${ARGUMENTS:-the feature described above}
