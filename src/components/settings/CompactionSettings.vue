<script setup lang="ts">
import type { CompactionConfig } from '../../../shared/chat/chat-budget.js'
import { computed } from 'vue'
import { parseCompactionConfig } from '../../../shared/chat/chat-budget.js'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import SettingRow from './SettingRow.vue'

const config = computed<CompactionConfig>(() => appSettings.value.chatCompaction)

const commit = (next: CompactionConfig) => {
  const normalized = parseCompactionConfig(next) ?? {}

  void setSetting('chatCompaction', normalized)
}

const updateEnabled = (value: unknown) => {
  if (typeof value !== 'boolean') {
    return
  }

  const next: CompactionConfig = { ...config.value }

  if (value) {
    delete next.enabled
  } else {
    next.enabled = false
  }

  commit(next)
}
</script>

<template>
  <div class="space-y-2">
    <h3 class="text-xs text-foreground-secondary">
      {{ $t('settings.compaction.title') }}
    </h3>

    <div class="divide-y rounded-lg border bg-background-100">
      <SettingRow
        :label="$t('settings.compaction.enabled.label')"
        :hint="$t('settings.compaction.enabled.hint')"
      >
        <template #default="{ labelId }">
          <PSwitch
            :model-value="config.enabled !== false"
            :aria-labelledby="labelId"
            @change="updateEnabled"
          />
        </template>
      </SettingRow>
    </div>
  </div>
</template>
