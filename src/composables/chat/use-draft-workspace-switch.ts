import type { ChatSession } from './session.js'
import { useRouter } from 'vue-router'

/** Moving an unsent draft between workspaces; the session owns the lock and the mapping write. */
export const useDraftWorkspaceSwitch = (session: () => ChatSession | undefined) => {
  const router = useRouter()

  const switchTo = async (target: string) => {
    const result = await session()?.switchDraftWorkspace(target)

    if (result?.openId) {
      void router.push(`/sessions/${result.openId}`)
    }
  }

  return { switchTo }
}
