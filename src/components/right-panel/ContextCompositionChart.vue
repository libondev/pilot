<script setup lang="ts">
import type { ChatContextCompaction, ChatMessage } from '../../../shared/chat/chat.js'
import type {
  CompositionColumn,
  CompositionKind,
  CompositionSystem,
} from './context-composition.js'
import { useMutationObserver } from 'pxd/composables/use-mutation-observer'
import { useResizeObserver } from 'pxd/composables/use-resize-observer'
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'
import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { createColorResolver } from '../common/css-color.js'
import { COMPOSITION_COLORS, COMPOSITION_KINDS, sessionComposition } from './context-composition.js'

const props = withDefaults(
  defineProps<{
    messages: readonly ChatMessage[]
    /** Tokens the fixed system prompt and its declarations occupy. */
    systemPromptTokens?: number
    /** The system message appended while the prompt inputs differ from what was frozen. */
    promptUpdate?: string | null
    /** The last message seq the conversation held when that update was rendered. */
    promptUpdateSeq?: number | null
    compaction?: ChatContextCompaction
    height?: number
  }>(),
  { systemPromptTokens: 0, promptUpdate: null, promptUpdateSeq: null, height: 140 },
)

const { t, n } = useI18n()

const SEGMENT_LABELS: Record<CompositionKind, string> = {
  prompts: 'rightPanel.context.compositionPrompts',
  replies: 'rightPanel.context.compositionReplies',
  thinking: 'rightPanel.context.compositionThinking',
  toolCalls: 'rightPanel.context.compositionToolCalls',
  system: 'rightPanel.context.compositionSystem',
}

const SYSTEM_LABELS: Record<CompositionSystem, string> = {
  prompt: 'rightPanel.context.compositionSystemPrompt',
  compaction: 'rightPanel.context.compositionCompaction',
  update: 'rightPanel.context.compositionPromptUpdate',
}

const BAR_GAP = 2
const BAR_MAX_WIDTH = 16
const BAR_RADIUS = 2
/** Legend items keep a bounded width; a third column appears once the panel holds it. */
const LEGEND_ITEM_MIN = 160
const LEGEND_ITEM_MAX = 220
const LEGEND_GAP = 32
/** A kind barely present still gets a readable sliver, in canvas pixels. */
const MIN_SEGMENT_HEIGHT = 5

const composition = computed(() =>
  sessionComposition({
    messages: props.messages,
    systemPromptTokens: props.systemPromptTokens,
    promptUpdate: props.promptUpdate,
    promptUpdateSeq: props.promptUpdateSeq,
    ...(props.compaction ? { compaction: props.compaction } : {}),
  }),
)

const totalTokens = computed(() =>
  COMPOSITION_KINDS.reduce((sum, kind) => sum + composition.value.totals[kind], 0),
)

const hasData = computed(() => composition.value.columns.length > 0 && totalTokens.value > 0)

const chartData = computed(() => {
  const xs: number[] = []
  const tops: Record<CompositionKind, number[]> = {
    prompts: [],
    replies: [],
    thinking: [],
    toolCalls: [],
    system: [],
  }

  composition.value.columns.forEach((column, index) => {
    xs.push(index)

    let cumulative = 0

    for (const kind of COMPOSITION_KINDS) {
      cumulative += column.values[kind]
      tops[kind].push(cumulative)
    }
  })

  return [xs, ...COMPOSITION_KINDS.map((kind) => tops[kind])] as uPlot.AlignedData
})

const percentText = (tokens: number) => {
  const total = totalTokens.value

  if (total <= 0) {
    return '—'
  }

  const percent = (tokens / total) * 100

  if (percent <= 0) {
    return '0%'
  }

  return percent < 1 ? '<1%' : `${Math.round(percent)}%`
}

const legendRows = computed(() =>
  COMPOSITION_KINDS.flatMap((kind) => {
    const tokens = composition.value.totals[kind]

    return tokens > 0
      ? [
          {
            key: kind as string,
            label: t(SEGMENT_LABELS[kind]),
            color: COMPOSITION_COLORS[kind],
            value: n(tokens, 'tokens'),
            percent: percentText(tokens),
          },
        ]
      : []
  }),
)

const legendItems = computed(() => {
  const items: { key: string; label: string; color: string; value?: string; percent?: string }[] = [
    ...legendRows.value,
  ]
  const failed = composition.value.failedTools

  if (failed > 0) {
    items.push({
      key: 'failed',
      label: t('rightPanel.context.compositionFailed', { count: n(failed) }),
      color: 'var(--color-red-600)',
    })
  }

  return items
})

const chartEl = shallowRef<HTMLDivElement>()
const plot = shallowRef<uPlot>()
const hovered = shallowRef<number | null>(null)
const size = shallowRef({ width: 0, height: 0 })
const colorResolver = createColorResolver(() => chartEl.value)

const legendStyle = computed(() => {
  const width = size.value.width
  let columns = 1

  if (width >= LEGEND_ITEM_MIN * 3 + LEGEND_GAP * 2) {
    columns = 3
  } else if (width >= LEGEND_ITEM_MIN * 2 + LEGEND_GAP) {
    columns = 2
  }

  const available = width > 0 ? (width - LEGEND_GAP * (columns - 1)) / columns : LEGEND_ITEM_MAX
  const itemWidth = Math.floor(Math.min(LEGEND_ITEM_MAX, available))

  return { gridTemplateColumns: `repeat(${columns}, ${itemWidth}px)` }
})

const barWidthCss = (u: uPlot) => {
  const pitch = Math.abs(u.valToPos(1, 'x', true) - u.valToPos(0, 'x', true)) / uPlot.pxRatio

  return Math.max(1, Math.min(pitch - BAR_GAP, BAR_MAX_WIDTH))
}

const roundedRect = (
  path: Path2D,
  x: number,
  y: number,
  width: number,
  height: number,
  topRadius: number,
  bottomRadius: number,
) => {
  const top = Math.max(0, Math.min(topRadius, width / 2, height))
  const bottom = Math.max(0, Math.min(bottomRadius, width / 2, height))

  path.moveTo(x + top, y)
  path.lineTo(x + width - top, y)
  path.arcTo(x + width, y, x + width, y + top, top)
  path.lineTo(x + width, y + height - bottom)
  path.arcTo(x + width, y + height, x + width - bottom, y + height, bottom)
  path.lineTo(x + bottom, y + height)
  path.arcTo(x, y + height, x, y + height - bottom, bottom)
  path.lineTo(x, y + top)
  path.arcTo(x, y, x + top, y, top)
  path.closePath()
}

/**
 * Canvas-pixel heights per kind, bottom-up. Small kinds hold the minimum and the rest is split by
 * value; a column shorter than the sum of the minimums grows to it so every segment stays readable.
 */
const columnHeights = (
  values: Record<CompositionKind, number>,
  naturalHeight: number,
  minHeight: number,
) => {
  const heights: Record<CompositionKind, number> = {
    prompts: 0,
    replies: 0,
    thinking: 0,
    toolCalls: 0,
    system: 0,
  }
  const pending = COMPOSITION_KINDS.filter((kind) => values[kind] > 0)

  if (pending.length === 0) {
    return heights
  }

  let remaining = Math.max(naturalHeight, pending.length * minHeight)

  while (pending.length > 0) {
    const total = pending.reduce((sum, kind) => sum + values[kind], 0)
    const small = pending.find((kind) => (values[kind] / total) * remaining < minHeight)

    if (small === undefined) {
      for (const kind of pending) {
        heights[kind] = (values[kind] / total) * remaining
      }

      break
    }

    heights[small] = minHeight
    remaining -= minHeight
    pending.splice(pending.indexOf(small), 1)
  }

  return heights
}

type ColumnSegment = {
  kind: CompositionKind
  top: number
  height: number
  topRadius: number
  bottomRadius: number
}

type ColumnLayout = { x: number; width: number; segments: ColumnSegment[] }

let layoutEpoch = 0
let columnLayoutCache: { plot: uPlot; epoch: number; layouts: ColumnLayout[] } | undefined

const columnLayouts = (u: uPlot): ColumnLayout[] => {
  if (columnLayoutCache?.plot === u && columnLayoutCache.epoch === layoutEpoch) {
    return columnLayoutCache.layouts
  }

  const columns = composition.value.columns
  const width = barWidthCss(u) * uPlot.pxRatio
  const cornerRadius = BAR_RADIUS * uPlot.pxRatio
  const minHeight = MIN_SEGMENT_HEIGHT * uPlot.pxRatio
  const baseline = u.valToPos(0, 'y', true)
  const layouts: ColumnLayout[] = []

  for (let index = 0; index < columns.length; index += 1) {
    const column = columns[index]!
    const heights = columnHeights(
      column.values,
      baseline - u.valToPos(column.total, 'y', true),
      minHeight,
    )
    const visible = COMPOSITION_KINDS.filter((entry) => heights[entry] > 0)

    if (visible.length === 0) {
      continue
    }

    let bottom = baseline
    const segments: ColumnSegment[] = []

    for (const entry of COMPOSITION_KINDS) {
      const height = heights[entry]

      if (height <= 0) {
        continue
      }

      const top = bottom - height

      segments.push({
        kind: entry,
        top,
        height,
        topRadius: visible.at(-1) === entry ? cornerRadius : 0,
        bottomRadius: visible[0] === entry ? cornerRadius : 0,
      })
      bottom = top
    }

    layouts.push({ x: u.valToPos(index, 'x', true) - width / 2, width, segments })
  }

  columnLayoutCache = { plot: u, epoch: layoutEpoch, layouts }

  return layouts
}

/** Only the column's own kind is filled here; the rounded ends go to the first and last visible kinds. */
const drawKind = (u: uPlot, kind: CompositionKind): Path2D => {
  const path = new Path2D()

  for (const layout of columnLayouts(u)) {
    for (const segment of layout.segments) {
      if (segment.kind === kind) {
        roundedRect(
          path,
          layout.x,
          segment.top,
          layout.width,
          segment.height,
          segment.topRadius,
          segment.bottomRadius,
        )
      }
    }
  }

  return path
}

const buildOptions = (width: number, height: number): uPlot.Options => {
  const colors = Object.fromEntries(
    COMPOSITION_KINDS.map((kind) => [kind, colorResolver.resolve(COMPOSITION_COLORS[kind])]),
  ) as Record<CompositionKind, string>

  const series: uPlot.Series[] = [
    { label: 'index' },
    ...COMPOSITION_KINDS.map((kind): uPlot.Series => ({
      label: kind,
      scale: 'y',
      stroke: colors[kind],
      fill: colors[kind],
      width: 0,
      points: { show: false },
      paths: (u) => ({
        stroke: null,
        fill: drawKind(u, kind),
        clip: null,
        band: null,
        flags: 0,
        width: 0,
        _fill: colors[kind],
      }),
    })),
  ]

  return {
    width,
    height,
    padding: [6, 4, 0, 4],
    legend: { show: false },
    cursor: {
      y: false,
      drag: { x: false, y: false },
      points: { show: false },
    },
    scales: {
      x: { time: false, range: (_u, min, max) => [min - 0.5, max + 0.5] },
      y: { range: (_u, _min, max) => [0, max == null || max <= 0 ? 1 : max * 1.05] },
    },
    axes: [{ show: false }, { show: false }],
    series,
    hooks: {
      setCursor: [
        (self) => {
          const idx = self.cursor?.idx
          hovered.value = idx == null || idx < 0 ? null : idx
        },
      ],
    },
  }
}

const build = () => {
  const el = chartEl.value

  if (!el || !hasData.value) {
    return
  }

  const { clientWidth: width, clientHeight: height } = el

  if (!width || !height) {
    return
  }

  plot.value?.destroy()
  colorResolver.clear()
  hovered.value = null
  layoutEpoch += 1
  plot.value = new uPlot(buildOptions(width, height), chartData.value, el)
  size.value = { width, height }
}

const hoveredColumn = computed<CompositionColumn | undefined>(() =>
  hovered.value == null ? undefined : composition.value.columns[hovered.value],
)

const hoveredTitle = computed(() => {
  const column = hoveredColumn.value

  if (!column) {
    return ''
  }

  return column.system
    ? t(SYSTEM_LABELS[column.system])
    : t('rightPanel.context.compositionMessage', { n: n(column.index ?? 0) })
})

const hoveredRows = computed(() => {
  const column = hoveredColumn.value

  return column
    ? COMPOSITION_KINDS.flatMap((kind) =>
        column.values[kind] > 0 ? [{ kind, value: column.values[kind] }] : [],
      )
    : []
})

const hoveredBox = computed(() => {
  const u = plot.value
  const index = hovered.value
  const column = hoveredColumn.value

  if (!u || index == null || !column || column.total <= 0 || !size.value.width) {
    return null
  }

  // CSS-pixel coordinates carry the plot padding only when asked in canvas pixels and scaled back.
  const ratio = uPlot.pxRatio
  const width = barWidthCss(u)
  const top = u.valToPos(column.total, 'y', true) / ratio
  const bottom = u.valToPos(0, 'y', true) / ratio

  return {
    left: u.valToPos(index, 'x', true) / ratio - width / 2,
    top,
    width,
    height: bottom - top,
  }
})

const tooltipStyle = computed(() => {
  const box = hoveredBox.value

  if (!box) {
    return undefined
  }

  const half = 72
  const center = Math.min(
    Math.max(box.left + box.width / 2, half),
    Math.max(half, size.value.width - half),
  )

  return { left: `${center}px`, top: '0px', transform: 'translateX(-50%)' }
})

let isDark = document.documentElement.classList.contains('dark')
useMutationObserver(
  () => document.documentElement,
  () => {
    const nextDark = document.documentElement.classList.contains('dark')

    if (nextDark !== isDark) {
      isDark = nextDark
      build()
    }
  },
  { attributeFilter: ['class'] },
)

useResizeObserver(chartEl, () => {
  const el = chartEl.value
  const current = plot.value

  if (!el) {
    return
  }

  const { clientWidth: width, clientHeight: height } = el

  if (!width || !height) {
    return
  }

  if (!current) {
    build()

    return
  }

  layoutEpoch += 1
  current.setSize({ width, height })
  size.value = { width, height }
})

onMounted(() => {
  build()
})

onBeforeUnmount(() => {
  plot.value?.destroy()
})

watch(chartData, () => {
  hovered.value = null
  layoutEpoch += 1

  if (!hasData.value) {
    plot.value?.destroy()
    plot.value = undefined

    return
  }

  if (!plot.value) {
    build()

    return
  }

  plot.value.setData(chartData.value)
})
</script>

<template>
  <div class="flex flex-col gap-2">
    <div v-show="hasData" class="relative w-full border-b" :style="{ height: `${height}px` }">
      <div ref="chartEl" class="size-full" @pointerleave="hovered = null"></div>

      <div
        v-if="tooltipStyle && hoveredColumn"
        class="pointer-events-none absolute z-10 min-w-32 rounded-lg bg-background-100 p-2.5 text-xs shadow-border-menu"
        :style="tooltipStyle"
      >
        <div class="mbe-1.5 whitespace-nowrap text-foreground-secondary">
          {{ hoveredTitle }}
        </div>

        <div class="flex flex-col gap-1">
          <div v-for="row in hoveredRows" :key="row.kind" class="flex items-center gap-2">
            <span
              class="size-2 shrink-0 rounded-full"
              :style="{ backgroundColor: COMPOSITION_COLORS[row.kind] }"
            ></span>
            <span class="flex-1 whitespace-nowrap text-foreground-secondary">{{
              t(SEGMENT_LABELS[row.kind])
            }}</span>
            <span class="shrink-0 tabular-nums whitespace-nowrap text-foreground">{{
              n(row.value, 'tokens')
            }}</span>
          </div>
        </div>
      </div>
    </div>

    <p v-if="!hasData" class="text-xs text-foreground-secondary">
      {{ t('rightPanel.context.compositionEmpty') }}
    </p>

    <template v-else>
      <ul class="grid gap-x-8 gap-y-3 pbs-3 text-xs" :style="legendStyle">
        <li v-for="item in legendItems" :key="item.key" class="flex min-w-0 items-center gap-2">
          <span
            class="size-2 shrink-0 rounded-full"
            :style="{ backgroundColor: item.color }"
          ></span>
          <span class="min-w-0 flex-1 truncate text-foreground-secondary">{{ item.label }}</span>
          <template v-if="item.value !== undefined">
            <span class="tabular-nums text-foreground">{{ item.value }}</span>
            <span class="w-10 text-right tabular-nums text-foreground-secondary">{{
              item.percent
            }}</span>
          </template>
        </li>
      </ul>
    </template>
  </div>
</template>
