## PXD Docs index: https://pxd.libondev.cn/llms.txt

Any docs page is also served as raw Markdown: append `.md` to its URL.
Before using a PXD component, read https://pxd.libondev.cn/components/.md and take its props, slots, events and methods from the tables there - do not guess prop names.

## i18n

Every user-facing string goes through `$t('key')` (or `useI18n()` when a component needs `locale`, `d` or `n`); messages live in `src/locales/*.json`. Add a key to `en.json` and to every other catalog in the same change - `en` is the source language.

## IPC payloads

Arguments to `window.electronAPI` are structure-cloned, and a clone cannot copy a Proxy. State read out of `ref`/`reactive`/props is always a proxy, so an object payload must be unwrapped with `plain()` from `src/ipc/plain.ts` at the call site. A payload built as an object literal in the same expression is already plain. Skipping this fails in the renderer with "An object could not be cloned." before the main process sees the call - so a missing main-process log is the symptom, not a cause.
