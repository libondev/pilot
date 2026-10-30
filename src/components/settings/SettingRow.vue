<script setup lang="ts">
import { useId } from 'vue'

defineProps<{
  label: string
  labelSuffix?: string
  description?: string
  labelClass?: string
}>()

const { t } = useI18n()

const labelId = useId()

const descriptionRows = 2
</script>

<template>
  <div class="p-3" role="group" :aria-labelledby="labelId">
    <div class="flex not-last:mbe-1 flex-col gap-3 md:flex-row md:items-start md:justify-between">
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-2">
          <span :id="labelId" class="text-sm font-medium text-foreground" :class="labelClass">
            {{ label }}
          </span>
          <span v-if="labelSuffix" class="font-mono font-normal text-xs text-foreground-secondary">
            {{ labelSuffix }}
          </span>

          <slot name="badge" />
        </div>

        <PEllipsisText
          v-if="description"
          action
          :text="description"
          :rows="descriptionRows"
          :more-text="t('settings.expand')"
          :less-text="t('settings.collapse')"
          class="text-xs mt-0.5 text-foreground-secondary"
        />
      </div>

      <div class="min-w-0 md:shrink-0 flex items-center gap-1">
        <slot :labelId="labelId" />
      </div>
    </div>

    <slot name="note" />
  </div>
</template>
