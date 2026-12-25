<script setup lang="ts">
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'
import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { createColorResolver } from './css-color.js'

interface ChartSeries {
  label: string
  color: string
  area?: boolean
  dashed?: boolean
  /** `right` plots against a second y-axis on the right; the left one is the default. */
  axis?: 'left' | 'right'
  /** Formats this series' own value; falls back to `formatValue`. */
  format?: (value: number) => string
}

const props = withDefaults(
  defineProps<{
    data: uPlot.AlignedData
    series: ChartSeries[]
    height?: number
    zero?: boolean
    formatValue?: (value: number) => string
  }>(),
  { height: 160, zero: true },
)

const { locale } = useI18n()

const plotEl = shallowRef<HTMLDivElement>()
const plot = shallowRef<uPlot>()
const hovered = shallowRef<number | null>(null)

const colors = createColorResolver(() => plotEl.value)
const resolveColor = colors.resolve

const toAlpha = (color: string, alpha: number) => {
  const channels = color
    .match(/^rgba?\(([^)]+)\)/)?.[1]
    .split(/[\s,/]+/)
    .filter(Boolean)

  if (!channels || channels.length < 3) {
    return color
  }

  return `rgba(${channels[0]}, ${channels[1]}, ${channels[2]}, ${alpha})`
}

const bucketOf = (span: number) => {
  if (span > 90 * 86400) {
    return 'month'
  }

  if (span > 3 * 86400) {
    return 'day'
  }

  return 'time'
}

const bucketOptions: Record<'month' | 'day' | 'time', Intl.DateTimeFormatOptions> = {
  month: { month: 'short' },
  day: { month: 'short', day: 'numeric' },
  time: { hour: '2-digit', minute: '2-digit' },
}

/** The hovered point is named by its exact day, even when the axis ticks only show months. */
const headerOptions: Record<'month' | 'day' | 'time', Intl.DateTimeFormatOptions> = {
  month: { year: 'numeric', month: 'short', day: 'numeric' },
  day: { year: 'numeric', month: 'short', day: 'numeric' },
  time: { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' },
}

const formats = new Map<string, Intl.DateTimeFormat>()

const formatterOf = (
  span: number,
  options: Record<'month' | 'day' | 'time', Intl.DateTimeFormatOptions>,
  tag: string,
) => {
  const bucket = bucketOf(span)
  const key = `${locale.value}|${tag}|${bucket}`
  const cached = formats.get(key)

  if (cached) {
    return cached
  }

  const format = new Intl.DateTimeFormat(locale.value, options[bucket])
  formats.set(key, format)

  return format
}

const formatTime = (seconds: number, span: number) =>
  formatterOf(span, bucketOptions, 'axis').format(seconds * 1000)
const formatHeaderTime = (seconds: number, span: number) =>
  formatterOf(span, headerOptions, 'header').format(seconds * 1000)
const formatValue = (value: number) => props.formatValue?.(value) ?? String(value)
const formatOf = (item: ChartSeries) => item.format ?? formatValue

const span = computed(() => {
  const xs = props.data[0]

  if (!xs || xs.length === 0) {
    return 0
  }

  return Number(xs[xs.length - 1]) - Number(xs[0])
})

// Axis text is canvas fillText, so it needs the resolved font and color rather than the CSS stack.
const canvasFont = (size: number) => {
  const family = plotEl.value ? getComputedStyle(plotEl.value).fontFamily : 'system-ui'

  return `${size}px ${family}`
}

const buildOptions = (width: number, height: number): uPlot.Options => {
  const text = resolveColor('var(--color-foreground-secondary)')
  const grid = resolveColor('var(--color-border)')
  const font = canvasFont(11)
  const rightSeries = props.series.find((item) => item.axis === 'right')
  const formatRight = rightSeries ? formatOf(rightSeries) : formatValue

  const axes: uPlot.Axis[] = [
    {
      stroke: text,
      font,
      size: 26,
      gap: 6,
      space: 64,
      ticks: { show: false },
      grid: { show: false },
      values: (self, splits) => {
        const current = (self.scales.x.max ?? 0) - (self.scales.x.min ?? 0)

        return splits.map((value) => formatTime(value, current))
      },
    },
    {
      stroke: text,
      font,
      gap: 6,
      space: 32,
      ticks: { show: false },
      grid: { stroke: grid, width: 1 },
      values: (_self, splits) => splits.map((value) => formatValue(value)),
    },
  ]

  if (rightSeries) {
    axes.push({
      scale: 'y2',
      side: 1,
      stroke: text,
      font,
      gap: 6,
      space: 32,
      ticks: { show: false },
      grid: { show: false },
      values: (_self, splits) => splits.map((value) => formatRight(value)),
    })
  }

  const dashed = props.series.map((item) => Boolean(item.dashed))
  const pointSize = 9
  const pointWidth = 2

  const series: uPlot.Series[] = [
    { label: 'time' },
    ...props.series.map((item) => {
      const color = resolveColor(item.color)

      return {
        label: item.label,
        scale: item.axis === 'right' ? 'y2' : 'y',
        stroke: color,
        width: 1.5,
        dash: item.dashed ? [4, 4] : undefined,
        // A dashed reference line (the average) carries no markers of its own.
        ...(item.dashed ? { points: { show: false } } : {}),
        fill: item.area
          ? (self: uPlot) => {
              const gradient = self.ctx.createLinearGradient(
                0,
                self.bbox.top,
                0,
                self.bbox.top + self.bbox.height,
              )
              gradient.addColorStop(0, toAlpha(color, 0.22))
              gradient.addColorStop(1, toAlpha(color, 0))

              return gradient
            }
          : undefined,
      }
    }),
  ]

  return {
    width,
    height,
    padding: [4, 8, 0, 0],
    legend: { show: false },
    cursor: {
      y: false,
      drag: { x: false, y: false },
      focus: { prox: -1 },
      points: {
        size: pointSize,
        width: pointWidth,
        stroke: 'var(--color-blue-900)',
        fill: '#fff',
        // uPlot hides a series' hover marker only when `show` returns no element, which its typings omit.
        show: ((_self: uPlot, seriesIdx: number) => {
          if (dashed[seriesIdx - 1]) {
            return null
          }

          const point = document.createElement('div')
          point.style.width = `${pointSize}px`
          point.style.height = `${pointSize}px`
          point.style.marginLeft = `${-pointSize / 2}px`
          point.style.marginTop = `${-pointSize / 2}px`
          point.style.borderWidth = `${pointWidth}px`

          return point
        }) as unknown as () => HTMLElement,
      },
    },
    scales: {
      x: { time: true },
      y: props.zero
        ? {
            range: (_self, _min, max) => [0, max == null || max <= 0 ? 1 : max * 1.05],
          }
        : {},
      ...(rightSeries
        ? {
            y2: props.zero
              ? {
                  range: (_self, _min, max) => [0, max == null || max <= 0 ? 1 : max * 1.05],
                }
              : {},
          }
        : {}),
    },
    axes,
    series,
    hooks: {
      setCursor: [
        (self) => {
          const idx = self.cursor?.idx

          if (idx == null || idx < 0) {
            hovered.value = null

            return
          }

          hovered.value = idx
        },
      ],
    },
  }
}

const build = () => {
  const el = plotEl.value

  if (!el || !props.data[0]?.length) {
    return
  }

  const { clientWidth: width, clientHeight: height } = el

  // A chart built in a hidden pane has no size to draw into; the resize observer builds it once shown.
  if (!width || !height) {
    return
  }

  plot.value?.destroy()
  colors.clear()
  hovered.value = null
  plot.value = new uPlot(buildOptions(width, height), props.data, el)
}

const shown = computed(() => {
  const xs = props.data[0]

  if (!xs || xs.length === 0) {
    return null
  }

  const idx = Math.min(hovered.value ?? xs.length - 1, xs.length - 1)
  const time = Number(xs[idx])

  return {
    time: formatHeaderTime(time, span.value),
    rows: props.series.map((item, index) => {
      const value = props.data[index + 1]?.[idx]

      return {
        label: item.label,
        color: item.color,
        value: typeof value === 'number' ? formatOf(item)(value) : '—',
      }
    }),
  }
})

// pxd switches the palette through the root .dark class; the canvas keeps the colors it was built with.
const themeObserver = new MutationObserver(() => build())
const resizeObserver = new ResizeObserver(() => {
  const el = plotEl.value
  const current = plot.value

  if (!el) {
    return
  }

  if (!current) {
    build()

    return
  }

  const { clientWidth: width, clientHeight: height } = el

  if (width && height) {
    current.setSize({ width, height })
  }
})

onMounted(() => {
  resizeObserver.observe(plotEl.value!)
  themeObserver.observe(document.documentElement, { attributeFilter: ['class'] })
  build()
})

onBeforeUnmount(() => {
  resizeObserver.disconnect()
  themeObserver.disconnect()
  plot.value?.destroy()
})

watch(
  () => props.data,
  (data) => {
    hovered.value = null

    if (!plot.value) {
      build()

      return
    }

    if (data[0]?.length) {
      plot.value.setData(data)
    }
  },
)

watch(
  () => props.series,
  () => build(),
  { deep: true },
)
watch(locale, () => build())
</script>

<template>
  <div class="flex flex-col" :style="{ height: `${height}px` }">
    <div class="min-h-4 mb-1 flex items-center gap-3 overflow-hidden text-xs whitespace-nowrap">
      <span class="shrink-0 text-foreground-secondary tabular-nums">{{ shown?.time }}</span>

      <span
        v-for="row in shown?.rows"
        :key="row.label"
        class="inline-flex min-w-0 items-center gap-1 min-w-20 me-1"
      >
        <span class="size-2 shrink-0 rounded-full" :style="{ background: row.color }" />
        <span class="truncate text-foreground-secondary">{{ row.label }}</span>
        <span class="font-medium tabular-nums">{{ row.value }}</span>
      </span>
    </div>

    <div ref="plotEl" class="min-h-0 flex-1" />
  </div>
</template>

<style scoped>
:deep(.uplot) {
  width: 100%;
}

:deep(.uplot .u-cursor-x) {
  border-right-color: var(--color-gray-500);
}
</style>
