import type { ChatTocEntry } from './chat-toc.js'
import { useMotionReduced } from 'pxd/composables/use-motion-reduce'
import { useResizeObserver } from 'pxd/composables/use-resize-observer'
import { resolveScrollBehavior } from 'pxd/utils/dom'
import { off, on, raf, scheduleByRaf } from 'pxd/utils/event'
import { nextTick, onScopeDispose, ref, toValue, watch, type MaybeRefOrGetter } from 'vue'

/** How close to the bottom of the list "at the bottom" counts, in pixels. Kept from pxd's spy. */
const BOTTOM_TOLERANCE = 2

/**
 * The scroll offset a heading is scrolled to, and the line that decides which entry is active. The
 * list's own top edge, which is also what PToc's `offset: 0` means.
 */
const TOC_OFFSET = 0

/**
 * The conversation outline spy, following pxd's useScrollspy: a probe line at `TOC_OFFSET` below the
 * scroll container's top edge decides which entry is active, the bottom of the list hands the
 * highlight to the last entry, and updates are scheduled through rAF plus a resize observer.
 *
 * It differs from the PToc component in one unavoidable way: the message list is virtualized, so
 * entries outside the viewport have no element to scan or scroll to. The entries therefore come
 * from the session data, the active one is located over the rows the window renders (the row at the
 * probe is on screen by definition, so it is always rendered), and a far jump approaches its target
 * by estimate before the precise scroll.
 */
export const useChatToc = (options: {
  scroller: MaybeRefOrGetter<HTMLElement | null>
  entries: MaybeRefOrGetter<readonly ChatTocEntry[]>
  /** The list's own size estimate, for the first hop towards a far target. */
  itemSize: number
}) => {
  const motionReduced = useMotionReduced()
  const activeId = ref<string | null>(null)
  const scheduleUpdate = scheduleByRaf(update)

  /** The rows the virtual window renders, in list order: `data-index` carries the position in the
   * conversation and the rect top the real offset. */
  const placedRows = (el: HTMLElement) => {
    const rows: { index: number; top: number }[] = []

    el.querySelectorAll<HTMLElement>('[data-index]').forEach((row) => {
      const index = Number(row.dataset.index)

      if (Number.isFinite(index)) {
        rows.push({ index, top: row.getBoundingClientRect().top })
      }
    })

    return rows
  }

  function update() {
    const el = toValue(options.scroller)
    const list = toValue(options.entries)

    if (!el || !list.length) {
      activeId.value = null

      return
    }

    const { scrollTop, scrollHeight, clientHeight } = el

    // A reader at the bottom is reading the last section, even when its question has scrolled past
    // the probe under a long answer. A list that does not overflow is not "at the bottom".
    if (
      scrollHeight - clientHeight > 1 &&
      clientHeight + scrollTop >= scrollHeight - BOTTOM_TOLERANCE
    ) {
      activeId.value = list[list.length - 1]?.id ?? null

      return
    }

    const rows = placedRows(el)

    if (!rows.length) {
      activeId.value = null

      return
    }

    // The last row at or above the probe line owns the view. Rows render in list order, so the spy's
    // binary search from pxd applies; when the probe is above every row, the first one counts.
    const origin = el.getBoundingClientRect().top
    const probe = TOC_OFFSET + BOTTOM_TOLERANCE

    let low = 0
    let high = rows.length

    while (low < high) {
      const mid = (low + high) >> 1

      if (rows[mid].top - origin > probe) {
        high = mid
      } else {
        low = mid + 1
      }
    }

    const rendered = rows[Math.max(low - 1, 0)]?.index ?? -1

    // The section the reader is in: the last question asked at or before that row.
    activeId.value = list.findLast((entry) => entry.index <= rendered)?.id ?? null
  }

  const scrollToMessage = async (id: string) => {
    const el = toValue(options.scroller)
    const entry = toValue(options.entries).find((candidate) => candidate.id === id)

    if (!el || !entry) {
      return
    }

    for (let attempt = 0; attempt < 6; attempt += 1) {
      const anchor = el.querySelector<HTMLElement>(`[data-chat-toc="${CSS.escape(id)}"]`)

      if (anchor) {
        // The precise hop is PToc's own scrollTo: place the target `TOC_OFFSET` below the
        // container's top edge, with the behavior the motion preference asks for.
        const top =
          anchor.getBoundingClientRect().top -
          el.getBoundingClientRect().top +
          el.scrollTop -
          TOC_OFFSET

        el.scrollTo({
          top: Math.max(top, 0),
          behavior: resolveScrollBehavior('auto', motionReduced),
        })
        scheduleUpdate()

        return
      }

      // Estimate hops: land near the target so its row renders, each time re-estimating the
      // unmeasured stretch from the real average of the rows the previous hop brought in.
      const placed = placedRows(el)
      const nearest = placed.reduce<(typeof placed)[number] | undefined>((best, row) => {
        return !best || Math.abs(row.index - entry.index) < Math.abs(best.index - entry.index)
          ? row
          : best
      }, undefined)

      const first = placed.at(0)
      const last = placed.at(-1)
      const measured =
        first && last && last.index > first.index
          ? (last.top - first.top) / (last.index - first.index)
          : options.itemSize

      const estimate = nearest
        ? nearest.top -
          el.getBoundingClientRect().top +
          el.scrollTop +
          (entry.index - nearest.index) * measured
        : entry.index * options.itemSize

      el.scrollTo({ top: Math.max(estimate, 0), behavior: 'instant' })
      await nextTick()
      await new Promise((resolve) => raf(resolve))
    }

    scheduleUpdate()
  }

  watch(
    () => toValue(options.scroller),
    (el, previous) => {
      off(previous, 'scroll', scheduleUpdate)
      on(el, 'scroll', scheduleUpdate, { passive: true })
      scheduleUpdate()
    },
    { flush: 'post' },
  )

  // A sidebar drag or a window resize changes the viewport the probe reads against
  useResizeObserver(() => toValue(options.scroller), scheduleUpdate)

  // A switch of conversation re-renders the rows without a scroll event
  watch(
    () => toValue(options.entries),
    () => scheduleUpdate(),
  )

  onScopeDispose(() => {
    scheduleUpdate.cancel()
    off(toValue(options.scroller), 'scroll', scheduleUpdate)
  })

  return { activeId, scrollToMessage }
}
