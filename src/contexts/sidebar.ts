import { inject, provide, type InjectionKey } from 'vue'
import { useSidebar } from '../composables/layout/use-sidebar.js'

type Sidebar = ReturnType<typeof useSidebar>

const SIDEBAR: InjectionKey<Sidebar> = import.meta.env.DEV
  ? ('fe.layout.sidebar' as unknown as InjectionKey<Sidebar>)
  : Symbol('fe.layout.sidebar')

// There is one sidebar per window: the header owns it and the layout that shows it reads the same
// instance, so the state survives a page without a sidebar and never diverges between the two.
export const provideSidebar = () => {
  const sidebar = useSidebar()

  provide(SIDEBAR, sidebar)

  return sidebar
}

export const useSidebarContext = () => {
  const sidebar = inject(SIDEBAR)

  if (!sidebar) {
    throw new Error('useSidebarContext() must run under a component that provides the sidebar')
  }

  return sidebar
}
