import type { ElectronApi } from '../../shared/ipc/ipc-api.js'

/**
 * The preload's bridge, or undefined when the page runs outside Electron — for example in a plain
 * browser against the dev server, where there is no preload to expose it. Every composable reads it
 * from here rather than re-deriving the cast.
 */
export const electronApi = window.electronAPI as ElectronApi | undefined
