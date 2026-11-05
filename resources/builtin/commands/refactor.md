---
name: refactor
description: Audit a feature for contract drift, over-design, legacy debt and duplication, then refactor safely.
---

Refactor around the following target. A refactor changes structure, never behaviour.

1. Scope before scanning. If the target is broad, use recent change history to find the hot files; do not boil the ocean. Read AGENTS.md and the docs or ADRs that govern the area.
2. Establish the safety net first: identify the tests, type checks and commands that prove behaviour is unchanged. If none exist, say so and add the smallest one before changing code.
3. Audit the target for:
   - contract drift: types, runtime checks, docs and callers disagree;
   - over-design: abstractions, options or layers with no second use;
   - speed: repeated work, unnecessary IO, synchronous blockers, N+1 patterns;
   - legacy debt: compatibility branches, deprecated paths, dead code;
   - duplication: copy-paste logic and near-identical helpers;
   - re-exports: barrels or pass-through modules that add indirection without behaviour;
   - module boundaries: a file serving callers that change for reasons which never move together (split it), versus a shallow module whose interface is as big as its body, has one caller, or whose parts are always used together (fold it back). Size is not a boundary;
   - counter-intuitive code: names, control flow, implicit side effects, ordering a new reader would guess wrong, comments that narrate the code or its history.
   Apply the deletion test to each candidate: does removing it concentrate complexity, or merely move it? Prefer deep modules: a small interface hiding real behaviour, with the seam in one place.
4. Produce a candidate list, strongest first. For each: files, the friction and its evidence, the change in plain words, the net deletion (what disappears, and roughly how much code goes with it), the behaviour it must preserve, the verification, and the risk. Do not edit anything in this step.
5. After the user picks a candidate, refactor in small verifiable slices. Replace, do not layer: delete the old path instead of adding a parallel one. Run the safety net after every slice.
6. If a change would alter behaviour, stop and propose it as a separate change.

Target: ${ARGUMENTS:-the area described above}
