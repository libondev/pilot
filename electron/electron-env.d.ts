/// <reference types="vite-plugin-electron/electron-env" />

export type ChromeColors = { backgroundColor: string; symbolColor: string }

// This file exports, so it is a module: the augmentation needs declare global to reach process.env
declare global {
  namespace NodeJS {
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
      /** /dist/ or /public/ */
      VITE_PUBLIC: string
    }
  }
}
