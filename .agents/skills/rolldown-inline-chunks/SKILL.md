---
disable-model-invocation: true
name: rolldown-inline-chunks
description: Tune or measure Rolldown output.codeSplitting.inlineChunks for Pilot's Electron/Vite build, including baselines, size trials and browser checks.
---

# Rolldown inlineChunks

## Scope the option to the browser build

Pilot's resolved config has `client`, `ssr`, `electron_main` and `electron_preload` environments. Top-level `build.rolldownOptions` is inherited by `electron_main` and `ssr`, so keep shared settings (`minShareCount`, `groups`) there and put `inlineChunks` only under:

```ts
environments: {
  client: {
    build: {
      rolldownOptions: {
        output: {
          codeSplitting: {
            inlineChunks: { maxSize: 32 * 1024 },
          },
        },
      },
    },
  },
}
```

Vite merges nested `codeSplitting` objects, so the top-level `groups` and `minShareCount` remain active for the client build.

Prerequisites to confirm with `resolveConfig` or Vite source:
- Rolldown >= 1.5.0 (bundled by `@voidzero-dev/vite-plus-core`, aliased as `vite`).
- Client output is ESM with `preserveModules` and `experimental.onDemandWrapping` off and `strictExecutionOrder` unset; enabling inlining turns strict order on.
- Vite sets `preserveEntrySignatures: false` for the browser app build inside `resolveRolldownOptions`. Pilot's `index.html` is the only entry and nothing outside the bundle consumes entry exports.

## Measure altered builds

Create a temporary `.mjs` script under the git-ignored `release/measure/` so Node resolves the project's `vite`, and write trial outputs to `os.tmpdir()` so Tailwind never scans them. Write scripts as files; inline `node -e` snippets with `=>` break in this shell. Delete the script and temp outputs afterwards.

Use programmatic `build()`:

```js
import { build } from 'vite'

await build({
  configFile: './vite.config.ts',
  mode: 'production',
  logLevel: 'warn',
  environments: {
    client: {
      build: {
        outDir: path.join(os.tmpdir(), 'pilot-measure', label, 'client'),
        emptyOutDir: true,
        rolldownOptions: {
          output: {
            codeSplitting: {
              inlineChunks: { maxSize, maxDuplicatedSize },
            },
          },
        },
      },
    },
  },
  plugins: [measurePlugin],
})
```

Vite `build()` builds only the first (`client`) environment, so Electron builds do not run or overwrite `dist-electron`.

Pitfalls:
- Inline config merges nested objects with `vite.config.ts`: pass both `maxSize` and `maxDuplicatedSize` explicitly in every trial, using `51200` for the default cap.
- Set `maxSize: 0` to disable inlining for the pre-change baseline.
- Add a plugin with `applyToEnvironment: (env) => env.name === 'client'` and `generateBundle: { order: 'post', handler(options, bundle) }` to capture each chunk's `fileName`, `code`, `imports`, `isEntry`, `moduleIds`, `viteMetadata.importedCss`, and HTML assets. Gzip each file separately with `zlib.gzipSync`.
- Initial load: entry chunks plus transitive `imports`. CSS: HTML `<link rel="stylesheet">` hrefs plus `importedCss` of loaded chunks.
- Routes: match chunks by `moduleIds` ending in `src/pages/sessions/[id].vue` and `src/pages/settings.vue`; `/settings` defaults to `src/components/settings/AppearanceSection.vue` because `settingsSection` defaults to `appearance` in `src/settings/schema.ts`. Include each route's transitive static imports and count each file once in the visit.

## Choose values

Build the current config, the strict-execution-order baseline (`output.strictExecutionOrder: true`, inlining off), and maxSize values across 4–64 KiB. Compare each build against strict:

- Locate any jump in total gzip bytes where a common chunk starts being copied; test one or two values between that value and the previous one.
- If total gzip is still a concern, lower `maxDuplicatedSize` around `chunk module size × (copies − 1)`. Record module sizes from a post-order `transform` hook only as an estimate; they differed from Rolldown's calculation by hundreds of bytes, so test caps around the estimate rather than at an exact boundary.
- Pilot is local Electron: per `AGENTS.md`, prefer fewer request files over gzip/total bytes. The default 50 KiB cap gave fewer route and section files than the lowered cap; `maxSize` around 32 KiB reached the same minimum file counts as 24 KiB with slightly lower measured bytes. Re-check against the current module graph instead of treating these numbers as fixed.

## Verify

1. Run `pnpm test`, `pnpm typecheck`, and `pnpm exec vp build`.
2. Copy the pre-change production `dist` outside the project before rebuilding the chosen config.
3. Serve the chosen build with `pnpm exec vp preview --port 4173 --host 127.0.0.1` and the copied build on another port.
4. In the browser tool, compare network requests, page snapshots, console errors, and body computed-style hashes on the measured routes.
5. Check CSS output with `postcss` for duplicated rules or changed rule order; if styles must preserve order, exclude CSS from inlining and re-measure.
6. Remove temporary scripts and builds. If the build fails on a concurrent `vite.config.ts` edit, do not revert it; report the blocker.
