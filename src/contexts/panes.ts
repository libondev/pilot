import { inject, provide, type InjectionKey } from 'vue'
import { usePanes } from '../composables/layout/use-panes.js'

type Panes = ReturnType<typeof usePanes>

// Symbol.for survives a hot update, so provide and inject still resolve to the same symbol.
const PANES = Symbol.for('fe.layout.panes') as InjectionKey<Panes>

// One set of panes per window, so both columns survive a page without them and never diverge.
export const providePanes = () => {
  const panes = usePanes()

  provide(PANES, panes)

  return panes
}

export const usePanesContext = () => {
  const panes = inject(PANES)

  if (!panes) {
    throw new Error('usePanesContext() must run under a component that provides the panes')
  }

  return panes
}
