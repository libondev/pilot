# Agents

This is a brand-new project in rapid iteration: do not write any compatibility code for historical behavior or data, and breaking changes are allowed.

Prioritize performance and minimal code: avoid over-engineering, speculative abstractions, redundant parallel state, and unnecessary allocations or temporary instances. Pick the fastest, simplest solution that directly solves the requirement, and keep code concise.

## Checks

Run these before finishing an edit; each exits non-zero on failure.

- `vp install` — sync dependencies (uses the Volta/Catalog pins).
- `vp check --fix <files>` — format, lint and tsrs type-check the touched files; `vp check --continue-on-error` reports all checks in one pass.
- `vpr typecheck` — `vue-tsc` for Vue templates plus `tsrs` for `tsconfig.node.json`; still required because the tsrs type-check inside `vp check` does not report Vue template diagnostics.
- `vp test run` — full suite before finishing. `vp test run --since-last-run` (experimental) gives faster feedback after an edit; `--last-failed` only retries known failures, never selects tests after a new edit.
- `vpr build:app` — validates the remote helper manifest and builds the CLI, renderer and Electron main process.

## PXD docs

Before using a PXD component, read the docs shipped with the installed package: `node_modules/pxd/docs/README.md` (`components/<name>.md`, `composables/<name>.md`, `guide/`). Take props, slots, events and methods from those tables; never guess names.

## Remote helper (Go)

WSL, SSH and Codespaces workspaces launch static Linux helpers compiled from `helper/` and `helper/askpass/` into `resources/remote-helper/` (packaged via `extraResources`). Binaries and the generated `manifest.json` are gitignored: never commit binaries or hand-edit `manifest.json`.

- Rebuild with `vpr build:helper` (needs Go 1.22+; `--force` or `PILOT_FORCE_HELPER_BUILD=1` forces a rebuild). It skips when `manifest.json` matches the Go sources and target digests. On Windows without host Go it falls back to Go inside WSL (`PILOT_WSL_DISTRO` overrides detection); macOS and Linux require host Go. `vpr build:app` and `vpr build` validate the manifest without invoking Go; `vpr release` passes `--force`.
- When changing any Go code under `helper/` or `helper/askpass/`, bump `helperVersion` (`helper/protocol.go`) and `remoteHelperVersion` (`electron/main/workspace/protocol.ts`) together, update any tests/fixtures pinning the version, and run `vpr build:helper` before testing or packaging. A stale or mismatched build fails handshake with `protocol_mismatch`.
- TypeScript/Vue-only changes must leave both version constants unchanged and reuse the matching binaries. If build targets, output names or flags change, keep validation in `scripts/build-remote-helper.mjs` in sync and rebuild with `--force`.

## Remote workspaces and host paths

A remote (WSL, SSH, Codespaces) workspace's tools execute on that connection, so every path handed to the model must be openable by that connection's tools. A path that resolves to this computer is read-only and only inside a registered skill folder.

- `createPathResolver` returns `{ path, location }`; never pass only `path` across a connection boundary. `withResolvedPath` (`electron/main/tools/builtins.ts`) dispatches by `location.connectionId`: host skill paths run on the local backend for `read` / `ls` / `grep` (and `find`, which honours `location` itself) and are refused for `edit` / `write`.
- The host folders a remote workspace may read are exactly `hostSkillRoots()` (`electron/main/skill-roots.ts`: global `~/.agents/skills`, enabled path sources, `resources/builtin/skills`), wired through `workspacePathOptions()` in `electron/main/workspace/registry.ts`. A Windows drive or UNC path outside them is rejected by `createPathResolver` with a clear error, never joined under the remote cwd.
- A skill is a folder: its scripts execute only where `bash` runs (the workspace connection). Reading a host skill's `SKILL.md` and its referenced files from a remote workspace works through the read-only route above; running scripts from it needs an explicit deploy of the folder into the connection's filesystem. Never add a silent host fallback to `bash` or scripts.
- Any new tool taking a `path`, or a new host-side path source (commands, agents, hooks, MCP), must keep this invariant and be covered by the real WSL integration test that reads a host skill reference from a remote workspace.

## Chat transcript (`PBubbleGroup`)

The transcript `PBubbleGroup` in `src/components/chat/ChatView.vue` and `src/components/right-panel/SubagentThread.vue` deliberately does not enable `virtual`. Its rows keep changing height while the user scrolls: markdown, prompt folds and pictures settle after a page lands, replies stream in, and variant switches or compaction summaries resize rows in place. Virtualized rendering positions rows from index plus estimated/measured heights, so swapping and re-measuring visible rows makes the scroll position jump. The view also relies on the `#header` and `#footer` slots (load earlier, live tail), which exist only in non-virtual data mode. Do not turn on `virtual` or propose it as a performance fix for the transcript; measure a reported bottleneck before assuming missing virtualization is the cause.

- `:data` holds only persisted `ChatMessage[]` (never `earlier`, `streaming`, `pendingSteer` or `compaction` pseudo-items), and `#item` must never subscribe to `streaming`, `parts` or `queue`; live content belongs inside `#footer` (`src/components/chat/ChatLiveTail.vue`).
- Scope `content-visibility: auto` to `.pxd-bubble-group--items > .pxd-bubble-group--item` so it never wraps the live tail in `#footer`.
- Call `forceStickToBottom()` in the `post` watch after the next session lands, not inside the `props.sessionId` watch while the old session is still mounted.
- Do not add idle flushing of offscreen markdown back to `src/components/chat/ChatMarkdown.vue`; keep `primeStaticMarkdownCache` on streaming unmount so the history handoff does not flash plain text.

## Discovery & gate caches

Main-process discovery and reads of workspace resources (skills, commands, hooks, agents, squads) go through `workspaceBackend(connectionId).fs` and the shared helpers in `electron/main/workspace/locations.ts` (`createGateCache`, `addGatePath`, `joinLocationPath`, `basenameLocationPath`). Do not maintain separate local `node:fs` and remote traversals or hand-rolled `probeGateSignature` caches; keep local-only branches strictly to atomic writes and moving files to trash.

## SQLite

Avoid repeated `json_extract` calls over large JSON columns on hot queries — materialize dedicated columns when queried frequently (as on `reply_variants`). Before adding an index, verify it is not already covered by a primary key or `unique` constraint prefix.

## Bundling

Pilot loads its assets from local disk inside Electron: prefer fewer chunk requests and less startup parse over gzip bytes, total build size or returning-visitor cache invalidation.

Top-level `build.rolldownOptions` is inherited by the `ssr` and `electron_main` environments; put browser-only build options under `environments.client.build` and keep them off the Electron builds.

## i18n

Every user-facing string goes through `$t('key')` (or `useI18n()` when a component needs `locale`, `d` or `n`); add the key to `en.json` and every other catalog in `src/locales/*.json` in the same change.

Hint copy (`InfoHint`, `*.hint`, section hints) follows the Comments rule: say what the screen cannot show - a hidden mechanic, a side effect, a constraint, or where a value is also read. Never restate the label or explain files, frontmatter keys or field placement.

## IPC payloads

Always call the main process through `src/ipc/electron-api.ts`, never raw `window.electronAPI`: `wrapElectronApi` runs `unwrapForIpc` (`shared/ipc/plain.ts`) on every argument so Electron's structured clone never sees a Vue Proxy. Under Vue 3.5, `'__v_raw' in reactive(obj)` returns `false`; read `__v_raw` directly when unwrapping proxies.

## Agent bridge (`pilot_ui`)

The renderer bridge (`src/ipc/agent-bridge.ts`) is reached through `pilot_ui` (`electron/main/tools/pilot-ui.ts`) and gated by `stepIsAllowed` (`src/ipc/agent-policy.ts`).

- `setValue` writes on the settings page, or on an element marked `data-press-ok`. A config write that does not need the UI belongs in `pilot_config`.
- `press` runs only on a button inside `data-press-ok`; a button inside `data-agent-hidden` stays out of reach even if marked.
- `data-agent-confirm` wins over everything: the step is refused and the mark's sentence goes back to the model. There is no confirmation UI yet, so never approve a marked step silently.
- `data-agent-secret`, or a password / one-time-code field, keeps a value out of `snapshot`, `query` and `act` results.
- Do not register `registerTools` / WebMCP: that would hand the window's controls to any browser agent.

## Observers

In renderer code, never construct `IntersectionObserver`, `MutationObserver` or `ResizeObserver` directly. Use the PXD composables `useIntersectionObserver`, `useMutationObserver` and `useResizeObserver` (`pxd/composables/<name>`): they pool/share native instances where possible, handle target changes and release observers with the component scope. The only exception is script injected into third-party pages (`electron/main/browser/page-script.ts`), which runs in the page's own world rather than the Vue renderer.

## Reactivity

Use `shallowRef` as the default for reactive state. Use `ref` only when deep reactivity is genuinely required — a nested field is mutated in place and read by a render, computed or deep watcher. Prefer replacing values over mutating them so `ref` stays the exception, and mark the place that needs the deep behavior. Expose read-only views of `shallowRef` or large lists/configs with `shallowReadonly(...)`, never deep `readonly(...)`.

## Conditions

Branch on the positive case so the normal path reads first: `if (ready) { ... } else { ... }`, never `if (!ready) { ... } else { ... }`; `v-if` / `v-else` follows the same rule.

One ternary picks one value; when a branch needs a condition of its own, use an if/else chain, `switch`, lookup table, or a computed in templates. Never nest ternaries.

## Comments

A comment earns its place only by saying what the code cannot: a non-obvious constraint, invariant, ordering requirement, platform quirk, security boundary, or cross-file contract. Keep the fact, not the story.

Do not write or keep lines that restate the code, narrate its shape, record change history (`used to`, `moved here`, ticket numbers), hold multi-paragraph design essays, or repeat the same fact. JSDoc follows the same rule: one line per unit or null-vs-absent contract, nothing for self-explanatory names.
