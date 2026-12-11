import type { ChatRunStatus, ChatSessionSummary } from '../../../shared/chat/chat.js'
import type { Component } from 'vue'
import { useI18n } from 'vue-i18n'
import ITablerAlertTriangleFilled from '~icons/tabler/alert-triangle-filled'
import ITablerBellZ from '~icons/tabler/bell-ringing-filled'
import ITablerCircleCheckFilled from '~icons/tabler/circle-check-filled'
import ITablerLoader from '~icons/tabler/loader'
import ITablerPlugConnectedX from '~icons/tabler/plug-connected-x'

export type SessionStatus = ChatRunStatus | 'running' | 'waiting'

export type SessionStatusMark = {
  icon: Component
  class: string
}

const statusMark: Record<SessionStatus, SessionStatusMark> = {
  waiting: { icon: ITablerBellZ, class: 'text-amber-700' },
  running: { icon: ITablerLoader, class: 'text-blue-700 motion-safe:animate-spin' },
  done: { icon: ITablerCircleCheckFilled, class: 'text-green-700' },
  error: { icon: ITablerAlertTriangleFilled, class: 'text-red-700' },
  interrupted: { icon: ITablerPlugConnectedX, class: 'text-purple-700' },
}

export const sessionStatusOf = (
  session: Pick<ChatSessionSummary, 'waiting' | 'running' | 'unread' | 'runStatus'> | undefined,
): SessionStatus | null => {
  if (!session) {
    return null
  }

  if (session.waiting) {
    return 'waiting'
  }

  if (session.running) {
    return 'running'
  }

  return session.unread ? session.runStatus : null
}

export const sessionStatusMarkOf = (
  session: Pick<ChatSessionSummary, 'waiting' | 'running' | 'unread' | 'runStatus'> | undefined,
): SessionStatusMark | null => {
  const status = sessionStatusOf(session)

  return status ? statusMark[status] : null
}

export const useSessionStatus = () => {
  const { t } = useI18n()

  const labelOf = (
    session: Pick<ChatSessionSummary, 'waiting' | 'running' | 'unread' | 'runStatus'> | undefined,
  ) => {
    if (!session) {
      return ''
    }

    // The pause names itself: "waiting for you" alone does not say what for
    if (session.waiting) {
      return t(`chat.status.waiting.${session.waiting}`)
    }

    const status = sessionStatusOf(session)

    return status ? t(`chat.status.${status}`) : ''
  }

  return {
    statusOf: sessionStatusOf,
    markOf: sessionStatusMarkOf,
    labelOf,
  }
}
