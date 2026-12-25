import { nextTick, onBeforeUnmount, shallowRef, watch } from 'vue'
import {
  collectBodyChunks,
  findMatchesInChunks,
  rangesFromMatches,
  type ChunkMatch,
} from './chat-find-dom.js'

const HIGHLIGHT_NAME = 'chat-find'
const ACTIVE_HIGHLIGHT_NAME = 'chat-find-active'
const TOP_INSET = 52
const BOTTOM_INSET = 16
const EARLIER_DEBOUNCE_MS = 180
const MAX_SELECTION_LENGTH = 200

export type UseChatFindOptions = {
  scrollContainer: () => HTMLElement | null
  hasEarlier: () => boolean
  loadEarlier: () => Promise<void>
  beforeScroll?: () => void
  onCloseFocus?: () => void
}

const supportsHighlights = () =>
  typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined'

const clearHighlights = () => {
  if (!supportsHighlights()) {
    return
  }

  CSS.highlights.delete(HIGHLIGHT_NAME)
  CSS.highlights.delete(ACTIVE_HIGHLIGHT_NAME)
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

const elementOfNode = (node: Node): HTMLElement | null =>
  node.nodeType === 1 ? (node as HTMLElement) : node.parentElement

export const useChatFind = (options: UseChatFindOptions) => {
  const open = shallowRef(false)
  const query = shallowRef('')
  const caseSensitive = shallowRef(false)
  const activeIndex = shallowRef(-1)
  const matchCount = shallowRef(0)
  const searchingEarlier = shallowRef(false)

  let matches: ChunkMatch[] = []
  let ranges: Range[] = []
  let epoch = 0
  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  let mutationFrame = 0
  let observer: MutationObserver | undefined
  let observedContainer: HTMLElement | null = null

  const cancelTimers = () => {
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer)
      debounceTimer = undefined
    }

    if (mutationFrame) {
      cancelAnimationFrame(mutationFrame)
      mutationFrame = 0
    }
  }

  const stopObserver = () => {
    observer?.disconnect()
    observer = undefined
    observedContainer = null
  }

  const applyHighlights = () => {
    if (!supportsHighlights()) {
      return
    }

    if (!open.value || ranges.length === 0) {
      clearHighlights()
      return
    }

    // Above PCodeBlock's default syntax highlight priority (0) so search paints cleanly over code.
    const allHighlight = new Highlight()
    allHighlight.priority = 10
    const activeHighlight = new Highlight()
    activeHighlight.priority = 11

    for (let index = 0; index < ranges.length; index += 1) {
      const range = ranges[index]!

      if (index === activeIndex.value) {
        activeHighlight.add(range)
      } else {
        allHighlight.add(range)
      }
    }

    CSS.highlights.set(HIGHLIGHT_NAME, allHighlight)
    CSS.highlights.set(ACTIVE_HIGHLIGHT_NAME, activeHighlight)
  }

  const pickInitialIndex = (container: HTMLElement): number => {
    const containerRect = container.getBoundingClientRect()
    let lastVisible = -1

    for (let index = 0; index < ranges.length; index += 1) {
      const rect = ranges[index]!.getBoundingClientRect()

      if (
        rect.height > 0 &&
        rect.bottom > containerRect.top + TOP_INSET &&
        rect.top < containerRect.bottom
      ) {
        lastVisible = index
      }
    }

    return lastVisible >= 0 ? lastVisible : ranges.length - 1
  }

  const refreshMatches = (mode: 'preserve' | 'selectInitial') => {
    const container = options.scrollContainer()

    if (!container || query.value.length === 0) {
      matches = []
      ranges = []
      activeIndex.value = -1
      matchCount.value = 0
      return
    }

    const previous = activeIndex.value >= 0 ? matches[activeIndex.value] : undefined
    const chunks = collectBodyChunks(container)
    const nextMatches = findMatchesInChunks(chunks, query.value, caseSensitive.value)
    const nextRanges = rangesFromMatches(document, nextMatches)

    matches = nextMatches
    ranges = nextRanges
    matchCount.value = nextMatches.length

    if (nextMatches.length === 0) {
      activeIndex.value = -1
      return
    }

    if (previous) {
      const preserved = nextMatches.findIndex(
        (match) =>
          match.startNode === previous.startNode && match.startOffset === previous.startOffset,
      )

      if (preserved >= 0) {
        activeIndex.value = preserved
        return
      }
    }

    if (mode === 'preserve' && activeIndex.value >= 0) {
      activeIndex.value = Math.min(activeIndex.value, nextMatches.length - 1)
      return
    }

    activeIndex.value = pickInitialIndex(container)
  }

  const scrollInnerContainers = (anchor: HTMLElement, container: HTMLElement, range: Range) => {
    let rect = range.getBoundingClientRect()
    let node: HTMLElement | null = anchor

    while (node && node !== container) {
      const style = getComputedStyle(node)
      const scrollsY =
        (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
        node.scrollHeight > node.clientHeight
      const scrollsX =
        (style.overflowX === 'auto' || style.overflowX === 'scroll') &&
        node.scrollWidth > node.clientWidth

      if (scrollsY || scrollsX) {
        const nodeRect = node.getBoundingClientRect()
        let moved = false

        if (scrollsY && (rect.top < nodeRect.top || rect.bottom > nodeRect.bottom)) {
          const center = nodeRect.top + nodeRect.height / 2
          node.scrollTop += rect.top + rect.height / 2 - center
          moved = true
        }

        if (scrollsX && (rect.left < nodeRect.left || rect.right > nodeRect.right)) {
          const center = nodeRect.left + nodeRect.width / 2
          node.scrollLeft += rect.left + rect.width / 2 - center
          moved = true
        }

        if (moved) {
          rect = range.getBoundingClientRect()
        }
      }

      node = node.parentElement
    }

    return rect
  }

  const revealActiveMatch = async (currentEpoch: number) => {
    const container = options.scrollContainer()
    const match = matches[activeIndex.value]
    let range = ranges[activeIndex.value]

    if (!container || !match || !range) {
      return
    }

    options.beforeScroll?.()

    const anchor = elementOfNode(match.startNode)
    anchor?.dispatchEvent(new CustomEvent('chat-find-reveal', { bubbles: true }))
    await nextTick()

    if (currentEpoch !== epoch || !open.value) {
      return
    }

    range = ranges[activeIndex.value]

    if (!range) {
      return
    }

    let rect = range.getBoundingClientRect()

    // Items with `content-visibility: auto` report zero rects until brought near the viewport.
    if (rect.width === 0 && rect.height === 0 && anchor) {
      const itemEl = anchor.closest<HTMLElement>('.pxd-bubble-group--item') ?? anchor
      const containerRect = container.getBoundingClientRect()
      const itemRect = itemEl.getBoundingClientRect()

      container.scrollTop += itemRect.top - containerRect.top - container.clientHeight / 3
      await nextFrame()

      if (currentEpoch !== epoch || !open.value) {
        return
      }

      if (!match.startNode.isConnected) {
        refreshMatches('preserve')
        applyHighlights()
      }

      range = ranges[activeIndex.value]

      if (!range) {
        return
      }

      rect = range.getBoundingClientRect()
    }

    if (anchor) {
      rect = scrollInnerContainers(anchor, container, range)
    }

    const containerRect = container.getBoundingClientRect()

    if (
      rect.top < containerRect.top + TOP_INSET ||
      rect.bottom > containerRect.bottom - BOTTOM_INSET
    ) {
      const visibleCenter =
        containerRect.top + TOP_INSET + (containerRect.height - TOP_INSET - BOTTOM_INSET) / 2
      container.scrollTop += rect.top + rect.height / 2 - visibleCenter
    }
  }

  const startObserver = () => {
    const container = options.scrollContainer()

    if (!container || typeof MutationObserver === 'undefined') {
      stopObserver()
      return
    }

    if (observer && observedContainer === container) {
      return
    }

    stopObserver()
    observedContainer = container
    observer = new MutationObserver(() => {
      if (mutationFrame) {
        return
      }

      mutationFrame = requestAnimationFrame(() => {
        mutationFrame = 0

        if (!open.value || query.value.length === 0) {
          return
        }

        refreshMatches('preserve')
        applyHighlights()
      })
    })
    observer.observe(container, { childList: true, subtree: true, characterData: true })
  }

  const searchEarlier = async (mode: 'initial' | 'prev') => {
    const currentEpoch = epoch
    const oldCount = matches.length

    searchingEarlier.value = true

    try {
      while (
        currentEpoch === epoch &&
        open.value &&
        query.value.length > 0 &&
        options.hasEarlier()
      ) {
        const container = options.scrollContainer()
        const itemsBefore = container?.querySelectorAll('.pxd-bubble-group--item').length ?? 0

        await options.loadEarlier()
        await nextTick()

        if (currentEpoch !== epoch || !open.value) {
          return
        }

        const nextContainer = options.scrollContainer()
        const itemsAfter = nextContainer?.querySelectorAll('.pxd-bubble-group--item').length ?? 0

        refreshMatches('preserve')

        if (mode === 'initial' && matches.length > 0) {
          activeIndex.value = matches.length - 1
          applyHighlights()
          await revealActiveMatch(currentEpoch)
          return
        }

        if (mode === 'prev' && matches.length > oldCount) {
          activeIndex.value = matches.length - oldCount - 1
          applyHighlights()
          await revealActiveMatch(currentEpoch)
          return
        }

        if (itemsAfter <= itemsBefore) {
          break
        }
      }

      if (currentEpoch === epoch && open.value && mode === 'prev' && matches.length > 0) {
        activeIndex.value = matches.length - 1
        applyHighlights()
        await revealActiveMatch(currentEpoch)
      }
    } finally {
      if (currentEpoch === epoch) {
        searchingEarlier.value = false
      }
    }
  }

  const scheduleEarlierSearch = () => {
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer)
    }

    const currentEpoch = epoch

    debounceTimer = setTimeout(() => {
      debounceTimer = undefined

      if (
        currentEpoch !== epoch ||
        !open.value ||
        query.value.length === 0 ||
        matches.length > 0 ||
        !options.hasEarlier()
      ) {
        return
      }

      void searchEarlier('initial')
    }, EARLIER_DEBOUNCE_MS)
  }

  watch([open, query, caseSensitive], ([isOpen, nextQuery]) => {
    epoch += 1
    cancelTimers()
    searchingEarlier.value = false

    if (!isOpen) {
      stopObserver()
      matches = []
      ranges = []
      activeIndex.value = -1
      matchCount.value = 0
      clearHighlights()
      return
    }

    if (nextQuery.length === 0) {
      stopObserver()
      matches = []
      ranges = []
      activeIndex.value = -1
      matchCount.value = 0
      clearHighlights()
      return
    }

    refreshMatches('selectInitial')
    applyHighlights()
    startObserver()

    if (matchCount.value > 0) {
      void revealActiveMatch(epoch)
    } else if (options.hasEarlier()) {
      scheduleEarlierSearch()
    }
  })

  const next = () => {
    if (!open.value || query.value.length === 0) {
      return
    }

    epoch += 1
    cancelTimers()

    if (matches.length > 0) {
      searchingEarlier.value = false
      activeIndex.value = (activeIndex.value + 1) % matches.length
      applyHighlights()
      void revealActiveMatch(epoch)
      return
    }

    if (options.hasEarlier()) {
      void searchEarlier('initial')
    }
  }

  const prev = () => {
    if (!open.value || query.value.length === 0) {
      return
    }

    epoch += 1
    cancelTimers()

    if (activeIndex.value > 0) {
      searchingEarlier.value = false
      activeIndex.value -= 1
      applyHighlights()
      void revealActiveMatch(epoch)
      return
    }

    if (options.hasEarlier()) {
      void searchEarlier('prev')
      return
    }

    if (matches.length > 0) {
      searchingEarlier.value = false
      activeIndex.value = matches.length - 1
      applyHighlights()
      void revealActiveMatch(epoch)
    }
  }

  const openWithSelection = () => {
    const container = options.scrollContainer()
    const selection = typeof window !== 'undefined' ? window.getSelection() : null

    if (
      container &&
      selection &&
      !selection.isCollapsed &&
      selection.anchorNode &&
      container.contains(selection.anchorNode)
    ) {
      const selected = selection.toString().trim()

      if (
        selected.length >= 1 &&
        selected.length <= MAX_SELECTION_LENGTH &&
        !selected.includes('\n') &&
        !selected.includes('\r')
      ) {
        query.value = selected
      }
    }

    open.value = true
  }

  const close = (closeOptions?: { restoreFocus?: boolean }) => {
    const wasOpen = open.value

    epoch += 1
    cancelTimers()
    stopObserver()
    clearHighlights()
    matches = []
    ranges = []
    activeIndex.value = -1
    matchCount.value = 0
    searchingEarlier.value = false
    open.value = false

    if (wasOpen && closeOptions?.restoreFocus !== false) {
      options.onCloseFocus?.()
    }
  }

  onBeforeUnmount(() => {
    epoch += 1
    cancelTimers()
    stopObserver()
    clearHighlights()
  })

  return {
    open,
    query,
    caseSensitive,
    activeIndex,
    matchCount,
    searchingEarlier,
    openWithSelection,
    close,
    next,
    prev,
  }
}
