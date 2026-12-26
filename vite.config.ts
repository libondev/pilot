import VueI18n from '@intlify/unplugin-vue-i18n/vite'
import Tailwindcss from '@tailwindcss/vite'
import Vue from '@vitejs/plugin-vue'
import { readFileSync } from 'node:fs'
import PxdDev from 'pxd/dev'
import PxdResolver from 'pxd/resolver'
import AutoImport from 'unplugin-auto-import/vite'
import IconsResolver from 'unplugin-icons/resolver'
import Icons from 'unplugin-icons/vite'
import Components from 'unplugin-vue-components/vite'
import electron, { simpleOptions } from 'vite-plugin-electron/multi-env'
import { defineConfig, lazyPlugins } from 'vite-plus'
import VueRouter from 'vue-router/vite'
import { modelCatalog } from './build/model-catalog.js'

const { appId } = JSON.parse(
  readFileSync(new URL('./electron-builder.json', import.meta.url), 'utf8'),
) as { appId?: string }

if (!appId) {
  throw new Error('electron-builder.json has no appId')
}

export default defineConfig(({ command, mode }) => {
  const isServe = command === 'serve'
  const isBuild = command === 'build'
  const isTest = mode === 'test'

  const ignorePatterns = [
    'dist',
    'dist-electron',
    'cli-dist',
    'release',
    'node_modules',
    '.vscode',
    '*.md',
    'src/types/*.ts',
  ]

  return {
    staged: {
      '*.{js,ts,tsx,vue,html,css}': 'vp check --fix',
    },
    pack: {
      entry: ['cli/index.ts'],
      format: ['esm'],
      platform: 'node',
      outDir: 'cli-dist',
      // cli-dist has no package.json marking it as ESM, so the extension carries it
      outExtensions: () => ({ js: '.mjs' }),
      // No node_modules ships beside the CLI outside the asar, so nothing may stay external
      deps: { alwaysBundle: [/.*/], onlyBundle: false },
      // jsonc-parser otherwise resolves to a UMD build whose internal requires the bundler cannot follow
      alias: { 'jsonc-parser': 'jsonc-parser/lib/esm/main.js' },
      // The CLI reaches electron/main/model-catalog.ts through the hook runner, so the
      // compiled catalog virtual module needs the same plugin the main build registers.
      plugins: [modelCatalog()],
      minify: isBuild,
    },
    fmt: {
      semi: false,
      tabWidth: 2,
      endOfLine: 'lf',
      printWidth: 100,
      singleQuote: true,
      trailingComma: 'all',
      bracketSpacing: true,
      insertFinalNewline: true,
      sortImports: {
        sortSideEffects: true,
        internalPattern: ['~/', '@/', '#/'],
        newlinesBetween: false,
        groups: [
          ['type-import', 'type-internal', 'type-parent', 'type-sibling', 'type-index'],
          ['value-builtin', 'value-external'],
          'value-internal',
          ['value-parent', 'value-sibling', 'value-index'],
          'unknown',
        ],
      },
      sortPackageJson: true,
      ignorePatterns,
    },
    test: {
      environment: 'node',
      // Off: the only stateful tests (chat-db, chat-store) point the data directory at a fresh temp
      // dir via setDataDirForTest() and chatDatabase() reopens on a path change, so shared workers
      // stay independent.
      isolate: false,
    },
    lint: {
      jsPlugins: [{ name: 'vite-plus', specifier: 'vite-plus/oxlint-plugin' }],
      rules: {
        curly: 'error',
        'vite-plus/prefer-vite-plus-imports': 'error',
        'no-eval': 'error',
        'typescript/no-floating-promises': 'error',
      },
      plugins: ['oxc', 'eslint', 'import', 'promise', 'unicorn', 'typescript', 'vue'],
      ignorePatterns,
      env: { builtin: true },
      options: { typeAware: true, typeCheck: true },
    },
    plugins: lazyPlugins(() => [
      ...(isTest ? [modelCatalog()] : []),
      PxdDev(),
      VueRouter({
        caseSensitive: true,
        dts: 'src/types/typed-router.d.ts',
      }),
      Vue({
        template: {
          compilerOptions: {
            isCustomElement: (tag) => tag === 'webview',
          },
        },
      }),
      VueI18n({
        include: ['src/locales/**'],
      }),
      Tailwindcss(),
      AutoImport({
        imports: ['vue', 'vue-i18n', 'vue-router'],
        dts: 'src/types/auto-imports.d.ts',
        include: [/[\\/]src[\\/]/],
      }),
      Components({
        resolvers: [
          IconsResolver({
            prefix: 'I',
            enabledCollections: ['tabler'],
          }),
          PxdResolver(),
        ],
        dts: 'src/types/components.d.ts',
      }),
      Icons({
        scale: 1,
        compiler: 'vue3',
      }),
      electron([
        ...simpleOptions({
          main: {
            input: 'electron/main/index.ts',
            plugins: [modelCatalog()],
            options: {
              define: { __APP_ID__: JSON.stringify(appId) },
              // Ships as one bundle instead of thousands of node_modules files: the main process
              // resolves and parses them before the first window exists. pi-codemode locates its
              // worker on disk, pi-images locates its wasm on disk, and @vscode/ripgrep's binary
              // is resolved from node_modules at runtime.
              resolve: {
                noExternal: true,
                external: ['@earendil-works/pi-codemode', '@earendil-works/pi-images'],
              },
              build: {
                sourcemap: isServe,
                minify: isBuild,
                outDir: 'dist-electron/main',
                // Empty per build instead of a config-time rmSync: vp lint/fmt load this config too
                emptyOutDir: true,
              },
            },
          },
          preload: {
            input: 'electron/preload/index.ts',
            options: {
              build: {
                sourcemap: isServe ? 'inline' : undefined,
                minify: isBuild,
                outDir: 'dist-electron/preload',
                emptyOutDir: true,
              },
            },
          },
        }),
        {
          name: 'image_worker',
          input: { index: 'electron/main/images/pi-images-worker.ts' },
          onstart: () => {},
          options: {
            resolve: {
              noExternal: true,
              external: ['@earendil-works/pi-images'],
            },
            build: {
              sourcemap: isServe,
              minify: isBuild,
              outDir: 'dist-electron/image-worker',
              emptyOutDir: true,
              rolldownOptions: {
                platform: 'node',
              },
            },
          },
        },
      ]),
    ]),
    optimizeDeps: {
      // The pi-* barrels pull in whole module graphs (pi-coding-agent alone is ~1.7s unbundled);
      // prebundling them once pays that in dev/test startup instead of on every test file import.
      include: [
        '@earendil-works/pi-coding-agent',
        '@earendil-works/pi-ai',
        '@earendil-works/pi-agent-core',
      ],
    },
    build: {
      reportCompressedSize: false,
      rolldownOptions: {
        output: {
          codeSplitting: {
            minShareCount: 3,
            groups: [{ name: 'vendor', test: /node_modules/ }],
          },
        },
      },
    },
    environments: {
      client: {
        build: {
          // Deep-merges over the root build.rolldownOptions rather than replacing it: inlineChunks
          // stays browser-only while the vendor group and minShareCount still apply.
          rolldownOptions: {
            output: {
              codeSplitting: {
                inlineChunks: {
                  maxSize: 32 * 1024,
                },
              },
            },
          },
        },
      },
    },
    clearScreen: false,
  }
})
