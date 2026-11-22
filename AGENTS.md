## PXD docs

Index: https://pxd.libondev.cn/llms.txt. Any page is also raw Markdown: append `.md` to its URL. Before using a PXD component, read https://pxd.libondev.cn/components/.md and take its props, slots, events and methods from the tables; do not guess prop names.

## i18n

Every user-facing string goes through `$t('key')` (or `useI18n()` when a component needs `locale`, `d` or `n`); messages live in `src/locales/*.json`. Add a key to `en.json` and to every other catalog in the same change - `en` is the source language.

## IPC payloads

`window.electronAPI` arguments are structure-cloned, and a clone cannot copy a Proxy. State read from `ref`/`reactive`/props is always a Proxy, so unwrap object payloads with `plain()` from `src/ipc/plain.ts` at the call site; an object literal built in the same expression is already plain. A missed unwrap throws "An object could not be cloned." in the renderer before the main process sees the call, so a missing main-process log is the symptom.

## Agent bridge (`pilot_ui`)

`createAgent` runs in the renderer (`src/ipc/agent-bridge.ts`); the model reaches it through `pilot_ui` in `electron/main/tools/pilot-ui.ts`. The gate is `stepIsAllowed` in `src/ipc/agent-policy.ts`. Press gating needs pxd's `AgentAllowedStep.els` (dev commits `a4f1bba0`, `eb224327`); without it every press is refused.

- `setValue` writes only while `location.hash` starts with `#/settings`. A config write that does not need the UI belongs in `pilot_config`.
- `press` runs only on a button inside `data-press-ok`; a button inside `data-agent-hidden` stays out of reach even if marked.
- `data-agent-confirm` wins over everything: the step is refused and the mark's sentence goes back to the model. There is no confirmation UI yet, so never approve a marked step silently.
- `data-agent-secret`, or a password / one-time-code field, keeps a value out of `snapshot`, `query` and `act` results.
- Do not register `registerTools` / WebMCP: that would hand the window's controls to any browser agent.

## Comments

A comment earns its place only by saying what the code cannot: a non-obvious constraint, invariant, ordering requirement, platform quirk, security boundary, or a contract another file relies on. Keep the fact, not the story.

Do not keep or write:

- a line that restates the code (`// save the draft`);
- change history (`used to`, `moved here`, `earlier builds`, ticket numbers);
- a design essay: a reason that needs a paragraph belongs in the commit message or a doc;
- the same fact twice, or once per branch.

JSDoc follows the same rule. One line for a unit or a null-vs-absent contract; nothing for a name that says it. Section banners are fine in a file long enough to need them.
