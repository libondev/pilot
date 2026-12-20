<script setup lang="ts">
import type { ToolInfo, ToolMode } from '../../../shared/tools/tool-catalog.js'
import type { Component } from 'vue'
import SettingRow from './SettingRow.vue'

defineProps<{
  row: ToolInfo
  label: string
  description: string
  options: { value: ToolMode; label: string }[]
  icons: Record<ToolMode, Component>
  showName?: boolean
}>()

const emit = defineEmits<{ setMode: [value: unknown] }>()

const { t } = useI18n()
</script>

<template>
  <SettingRow
    :label="label"
    :label-suffix="showName ? `(${row.name})` : undefined"
    :label-class="row.mode === 'off' ? 'line-through text-foreground-secondary' : ''"
    :description="description"
    :hint="row.locked ? t('settings.tools.locked') : ''"
  >
    <template #default="{ labelId }">
      <PToggleButtonGroup
        :multiple="false"
        size="xs"
        :options="options"
        :model-value="row.mode"
        :disabled="row.locked"
        :aria-labelledby="labelId"
        @change="(value) => emit('setMode', value)"
      >
        <PToggleButton
          v-for="option in options"
          :key="option.value"
          :value="option.value"
          icon-only
          :title="option.label"
          :aria-label="option.label"
        >
          <component :is="icons[option.value]" class="size-3.5" />
        </PToggleButton>
      </PToggleButtonGroup>
    </template>
  </SettingRow>
</template>
