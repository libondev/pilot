/// <reference types="vite-plugin-electron/electron-env" />

// This file has no imports or exports, so it is an ambient script: the namespace below merges into
// the global one directly, and `declare global` (which needs an external module) is not allowed.
declare namespace NodeJS {
  interface ProcessEnv {
    /**
     * The built directory structure
     *
     * ```tree
     * ├─┬ dist-electron
     * │ ├─┬ main
     * │ │ └── index.js    > Electron-Main
     * │ └─┬ preload
     * │   └── index.mjs   > Preload-Scripts
     * ├─┬ dist
     * │ └── index.html    > Electron-Renderer
     * ```
     */
    APP_ROOT: string
  }
}
