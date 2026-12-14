<script setup lang="ts">
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'
import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

interface ChartSeries {
  label: string
  color: string
  area?: boolean
  dashed?: boolean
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

const resolved = new Map<string, string>()

const resolveColor = (color: string) => {
  const cached = resolved.get(color)

  if (cached) {
    return cached
  }

  const probe = document.createElement('span')
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none'
  probe.style.color = color
  ;(plotEl.value ?? document.body).append(probe)
  const value = getComputedStyle(probe).color || color
  probe.remove()
  resolved.set(color, value)

  return value
}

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

const formats = new Map<string, Intl.DateTimeFormat>()

const timeFormat = (span: number) => {
  const bucket = bucketOf(span)
  const key = `${locale.value}|${bucket}`
  const cached = formats.get(key)

  if (cached) {
    return cached
  }

  const format = new Intl.DateTimeFormat(locale.value, bucketOptions[bucket])
  formats.set(key, format)

  return format
}

const formatTime = (seconds: number, span: number) => timeFormat(span).format(seconds * 1000)
const formatValue = (value: number) => props.formatValue?.(value) ?? String(value)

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

  const series: uPlot.Series[] = [
    { label: 'time' },
    ...props.series.map((item) => {
      const color = resolveColor(item.color)

      return {
        label: item.label,
        stroke: color,
        width: 1.5,
        dash: item.dashed ? [4, 4] : undefined,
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
        size: 9,
        width: 2,
        stroke: 'var(--color-background-100)',
        fill: 'var(--color-primary)',
      },
    },
    scales: {
      x: { time: true },
      y: props.zero
        ? {
            range: (_self, _min, max) => [0, max == null || max <= 0 ? 1 : max * 1.05],
          }
        : {},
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
  resolved.clear()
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
    time: formatTime(time, span.value),
    rows: props.series.map((item, index) => {
      const value = props.data[index + 1]?.[idx]

      return {
        label: item.label,
        color: item.color,
        value: typeof value === 'number' ? formatValue(value) : '—',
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
        class="inline-flex min-w-0 items-center gap-1.5"
      >
        <span class="size-1.5 shrink-0 rounded-full" :style="{ background: row.color }" />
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
