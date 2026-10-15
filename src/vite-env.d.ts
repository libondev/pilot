/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<{}, {}, any>
  export default component
}

type SettingsState = { value: Record<string, string>; error: string | null }

interface Window {
  electronAPI: {
    setChromeColors: (colors: { backgroundColor: string; symbolColor: string }) => void
    cli: {
      status: () => Promise<boolean>
      install: () => Promise<void>
      uninstall: () => Promise<void>
    }
    settings: {
      get: () => Promise<SettingsState>
      update: (patch: Record<string, string | null>) => Promise<void>
      onChange: (callback: (state: SettingsState) => void) => () => void
    }
  }
}
