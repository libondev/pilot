/// <reference types="vite/client" />

// oxlint's type pass does not read SFCs, so it needs this to resolve a `.vue` import at all. vue-tsc
// resolves the real file first, so the props of a component stay checked across components.
declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<{}, {}, any>
  export default component
}

// The model catalog is generated at build time from @opencode-ai/models (build/model-catalog.ts),
// so no file on disk carries its shape: this says what the renderer receives.
declare module 'virtual:model-catalog' {
  const catalog: import('../shared/providers/model-catalog.js').ModelCatalog
  export default catalog

  /** The newest models of each built-in preset, keyed by preset id. */
  export const presets: Record<
    string,
    import('../shared/providers/model-provider-schema.js').ModelDefinition[]
  >
}

// The shape of the bridge is declared once, in shared/ipc/ipc-api.ts, and the preload annotates its
// object with that same type. This file only says "the preload puts one on window, when there is a
// preload": the browser dev server has none, so the property is optional. It stays free of top-level
// imports so it remains an ambient script, which is what lets the wildcard module above and this
// interface merge into the global scope instead of augmenting it.
interface Window {
  electronAPI?: import('../shared/ipc/ipc-api.js').ElectronApi
}
