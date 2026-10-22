import { inject, provide, type InjectionKey } from 'vue'
import { useSidebar } from '../composables/layout/use-sidebar.js'

type Sidebar = ReturnType<typeof useSidebar>

// Symbol.for 走全局注册表：本模块被热更新重新求值后仍是同一枚 symbol，否则 provide 和 inject 会各拿一份新的。
const SIDEBAR = Symbol.for('fe.layout.sidebar') as InjectionKey<Sidebar>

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
