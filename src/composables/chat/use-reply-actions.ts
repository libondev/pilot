import type { ChatSession } from '../../composables/chat/session.js'
import type { Ref } from 'vue'
import { nextTick, ref } from 'vue'

type ReplyActionContext = {
  chat: ChatSession
  /** The conversation on screen, read when the action runs: a page may still be resolving its draft. */
  sessionId: () => string | undefined
  /** The one reply these actions may cut or extend; empty while a run is in flight. */
  lastReplyId: Readonly<Ref<string | undefined>>
  streaming: Readonly<Ref<boolean>>
  /** The list follows a replaced reply the way it follows the one being written. */
  stickToBottom: () => void
}

/** The box a bubble scrolls in: the nearest ancestor that actually scrolls. */
const scrollParentOf = (element: HTMLElement) => {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY

    if ((overflow === 'auto' || overflow === 'scroll') && node.scrollHeight > node.clientHeight) {
      return node
    }
  }

  return undefined
}

/**
 * The three actions that replace a finished reply — regenerate, continue, switch variant — each
 * with the guard that keeps a second click from racing the first.
 */
export const useReplyActions = ({
  chat,
  sessionId,
  lastReplyId,
  streaming,
  stickToBottom,
}: ReplyActionContext) => {
  const regenerating = ref(false)

  const regenerate = (messageId: string) => {
    const id = sessionId()

    if (!id || regenerating.value || messageId !== lastReplyId.value) {
      return
    }

    regenerating.value = true
    stickToBottom()
    void chat.regenerate().finally(() => {
      regenerating.value = false
    })
  }

  const continuing = ref(false)

  const continueReply = (messageId: string) => {
    if (continuing.value || messageId !== lastReplyId.value) {
      return
    }

    continuing.value = true
    stickToBottom()
    void chat.continueReply().finally(() => {
      continuing.value = false
    })
  }

  const switchingVariant = ref(false)

  const switchVariant = async (messageId: string, direction: -1 | 1, event?: MouseEvent) => {
    if (switchingVariant.value || streaming.value) {
      return
    }

    switchingVariant.value = true

    // Two answers to one question rarely have the same length, so the bubble changes height under
    // the pointer. When its start is already scrolled past, the reader is looking at the end of it —
    // the row this button lives in — so that end is what has to stay put; the list itself keeps
    // scrollTop, which would otherwise move the row out from under the click.
    const bubble = (event?.currentTarget as HTMLElement | null)?.closest<HTMLElement>(
      '[data-index]',
    )
    const container = bubble ? scrollParentOf(bubble) : undefined
    const before = bubble?.getBoundingClientRect()
    const pastTop = before && container ? before.top < container.getBoundingClientRect().top : false

    try {
      await chat.switchVariant(messageId, direction)

      if (bubble && container && before && pastTop) {
        await nextTick()
        container.scrollTop += bubble.getBoundingClientRect().height - before.height
      }
    } finally {
      switchingVariant.value = false
    }
  }

  return { regenerating, regenerate, continuing, continueReply, switchingVariant, switchVariant }
}
