# Agents

This is a brand-new project in rapid iteration: do not write any compatibility code for historical behavior or data, and breaking changes are allowed.

## PXD docs

Read the docs shipped with the installed package before using a PXD component: `node_modules/pxd/docs/README.md` is the index (`components/<name>.md`, `composables/<name>.md`, `guide/`), and you take props, slots, events and methods from the tables there, never guess names. They match the installed version; <https://pxd.libondev.cn/llms.txt> is only the online mirror of the latest release.

## Bundling

Pilot loads its assets from local disk inside Electron: prefer fewer chunk requests and less startup parse over gzip bytes, total build size or returning-visitor cache invalidation.

Top-level `build.rolldownOptions` is inherited by the `ssr` and `electron_main` environments; put browser-only build options under `environments.client.build` and keep them off the Electron builds.

## i18n

Every user-facing string goes through `$t('key')` (or `useI18n()` when a component needs `locale`, `d` or `n`); add the key to `en.json` and every other catalog in `src/locales/*.json` in the same change.

Hint copy (`InfoHint`, `*.hint`, section hints) follows the Comments rule: say what the screen cannot show - a hidden mechanic, a side effect, a constraint, or where a value is also read. Never restate the label or explain files, frontmatter keys or field placement.

## IPC payloads

`window.electronAPI` arguments are structure-cloned, and a clone cannot copy a Proxy. State read from a deep `ref`, `reactive`, or props holding one is a Proxy, so unwrap object payloads with `plain()` from `shared/ipc/plain.ts` at the call site; an object literal built in the same expression is already plain, and a value from `shallowRef` is too. A missed unwrap throws "An object could not be cloned." in the renderer before the main process sees the call, so a missing main-process log is the symptom.

## Agent bridge (`pilot_ui`)

The renderer bridge (`src/ipc/agent-bridge.ts`) is reached through `pilot_ui` (`electron/main/tools/pilot-ui.ts`) and gated by `stepIsAllowed` (`src/ipc/agent-policy.ts`).

- `setValue` writes on the settings page, or on an element marked `data-press-ok`. A config write that does not need the UI belongs in `pilot_config`.
- `press` runs only on a button inside `data-press-ok`; a button inside `data-agent-hidden` stays out of reach even if marked.
- `data-agent-confirm` wins over everything: the step is refused and the mark's sentence goes back to the model. There is no confirmation UI yet, so never approve a marked step silently.
- `data-agent-secret`, or a password / one-time-code field, keeps a value out of `snapshot`, `query` and `act` results.
- Do not register `registerTools` / WebMCP: that would hand the window's controls to any browser agent.

## Reactivity

Use `shallowRef` as the default for reactive state. Use `ref` only when deep reactivity is genuinely required — a nested field is mutated in place and read by a render, computed or deep watcher. Prefer replacing values over mutating them so `ref` stays the exception, and mark the place that needs the deep behavior.

## Conditions

Branch on the positive case so the normal path reads first: `if (ready) { ... } else { ... }`, never `if (!ready) { ... } else { ... }`; `v-if` / `v-else` follows the same rule.

One ternary picks one value; when a branch needs a condition of its own, use an if/else chain, `switch`, lookup table, or a computed in templates. Never nest ternaries.

## Comments

A comment earns its place only by saying what the code cannot: a non-obvious constraint, invariant, ordering requirement, platform quirk, security boundary, or a contract another file relies on. Keep the fact, not the story.

Do not keep or write:

- a line that restates the code (`// save the draft`);
- a walkthrough of the code's shape (what a branch, loop or field already says);
- change history (`used to`, `moved here`, `earlier builds`, ticket numbers);
- a design essay: a reason that needs a paragraph belongs in the commit message or a doc;
- the same fact twice, or once per branch.

JSDoc follows the same rule: one line per unit or null-vs-absent contract, nothing for a name that says it. One sentence; a second only for a real exception. The hint copy in `src/locales` follows the same test with the screen as its subject.
