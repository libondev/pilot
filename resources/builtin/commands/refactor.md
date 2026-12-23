---
name: refactor
description: Audit an area for drift, over-design, dead weight and duplication, then refactor in verifiable slices without changing behaviour.
---

Refactor around the following target. A refactor changes structure, never behaviour; removing a path and the API it served is part of the refactor, but a change to what the code does - semantics, output, defaults - waits for confirmation as a separate change. Never add a compatibility switch or layer to keep both.

1. Scope before scanning: one target per run, never the whole repository. If the target is broad, use recent changes or the call graph to find the hot files; do not boil the ocean. Read AGENTS.md and the docs or ADRs that govern the area; for PXD components take props, slots and events from `node_modules/pxd/docs/`, not memory.
2. Establish the safety net first: name the tests, type checks and commands that prove the behaviour which must survive. Type checks carry structural changes - renames, moves, deletions; logic changes need the smallest test that pins the outcome. Deleting a dead path is proven by having no callers and a passing type check, not by a test that freezes the old behaviour, and a characterization test that locks in incidental details is not a net. If no net exists, say so and add the smallest one before changing code. If the existing net cannot tell whether a slice broke behaviour, add to the net or shrink the slice first.
3. Audit the target for:
   - contract drift: types, runtime checks, docs and callers disagree;
   - over-design: abstractions, options or layers with no second use;
   - speed: repeated work, unnecessary IO, synchronous blockers, N+1 patterns;
   - duplication: copy-paste logic and near-identical helpers;
   - dead weight: barrel files, pass-through modules, compatibility branches, deprecated paths - in this project these are deleted outright, never weighed as a trade-off;
   - module boundaries: a file serving callers that change for reasons which never move together (split it), versus a shallow module whose interface is as big as its body, has one caller, or whose parts are always used together (fold it back). Size is not a boundary;
   - project invariants that drift: state held in a deep ref instead of shallowRef, a user-facing string missing from another locale catalog, `plain()` missing at an IPC call, agent-bridge marks on elements outside the documented ones;
   - counter-intuitive code: names, control flow, implicit side effects, ordering a new reader would guess wrong; the Comments rule in AGENTS.md governs the comments.
   Apply the deletion test to each candidate: does removing it concentrate complexity, or merely move it? Prefer deep modules: a small interface hiding real behaviour, with the seam in one place.
4. Produce a candidate list, strongest first, or say plainly that the audit found nothing worth changing - do not invent a refactor to deliver output. For each candidate: files, the friction and its evidence, the change in plain words, the net change (what disappears or appears, and roughly how much code moves with it), which part of the safety net verifies it, and the risk in one line. Do not edit anything in this step.
5. If the user named one target or candidate, refactor it without another round-trip; otherwise wait for the pick. Work in small verifiable slices, one change each. Replace, do not layer: delete the old path instead of adding a parallel one. Run the safety net after every slice and report which commands actually ran and what they printed. If a slice turns out to change behaviour, stop and propose it as a separate change for confirmation.
6. Finish with what changed: each file touched and what was removed, the net line change, the safety net results, and anything noticed but deliberately left for its own change.

Target: ${ARGUMENTS:-the area described above}
