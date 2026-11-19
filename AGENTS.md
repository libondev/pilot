## PXD Docs index: https://pxd.libondev.cn/llms.txt

Any docs page is also served as raw Markdown: append `.md` to its URL.
Before using a PXD component, read https://pxd.libondev.cn/components/.md and take its props, slots, events and methods from the tables there - do not guess prop names.

## i18n

Every user-facing string goes through `$t('key')` (or `useI18n()` when a component needs `locale`, `d` or `n`); messages live in `src/locales/*.json`. Add a key to `en.json` and to every other catalog in the same change - `en` is the source language.

## IPC payloads

Arguments to `window.electronAPI` are structure-cloned, and a clone cannot copy a Proxy. State read out of `ref`/`reactive`/props is always a proxy, so an object payload must be unwrapped with `plain()` from `src/ipc/plain.ts` at the call site. A payload built as an object literal in the same expression is already plain. Skipping this fails in the renderer with "An object could not be cloned." before the main process sees the call - so a missing main-process log is the symptom, not a cause.

## Agent bridge (`pilot_ui`)

`createAgent` runs in the renderer (`src/ipc/agent-bridge.ts`); the model reaches it through the `pilot_ui` tool in `electron/main/tools/pilot-ui.ts`. The gate is `stepIsAllowed` in `src/ipc/agent-policy.ts`, covered by `src/ipc/agent-policy.test.ts`: change the policy there, not inline in the bridge. Press gating needs pxd's `AgentAllowedStep.els` (dev commits `a4f1bba0`, `eb224327`); without it every press is refused.

- `setValue` writes only while `location.hash` starts with `#/settings`. A config write that does not need the UI belongs in `pilot_config`, not here.
- `press` runs only on a button inside `data-press-ok` — the page's promise that the press changes nothing a person has to undo. A button inside `data-agent-hidden` stays out of reach even if marked.
- `data-agent-confirm` wins over everything: the step is refused and the mark's sentence goes back to the model. There is no confirmation UI yet, so never approve a marked step silently.
- `data-agent-secret`, or a password / one-time-code field, keeps a value out of `snapshot`, `query` and `act` results.
- Do not register `registerTools` / WebMCP: that would hand the window's controls to any browser agent.
