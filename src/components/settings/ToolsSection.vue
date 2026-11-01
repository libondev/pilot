<script setup lang="ts">
import type { ApprovalRule } from '../../../shared/settings/approvals.js'
import type { ToolGroup, ToolInfo } from '../../../shared/tools/tool-catalog.js'
import { computed, onMounted, ref } from 'vue'
import { modelValueOf } from '../../../shared/chat/chat.js'
import { availableModels } from '../../composables/chat/catalog.js'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'

/**
 * The toggles are derived from the registry in the main process, so a new tool appears here without
 * touching this file: only its copy has to exist. The list is read once per visit; a change made by
 * another process (the CLI) shows up on the next one.
 */

const { t, te } = useI18n()

// Fixed order, so the page does not reshuffle when a tool is added
const groups: ToolGroup[] = ['workspace', 'app', 'chat']

const rows = ref<ToolInfo[]>([])
const error = ref('')

const grouped = computed(() =>
  groups
    .map((group) => ({ group, tools: rows.value.filter((row) => row.group === group) }))
    .filter((entry) => entry.tools.length > 0),
)

// MCP tools carry their server, and a server with no tool yet is simply absent: a second grouping
// level is what keeps two servers' tools apart without inventing a name for each row
const mcpServers = computed(() => {
  const byServer = new Map<string, ToolInfo[]>()

  for (const row of rows.value) {
    if (row.group !== 'mcp' || !row.serverId) {
      continue
    }

    byServer.set(row.serverId, [...(byServer.get(row.serverId) ?? []), row])
  }

  return [...byServer.entries()].map(([serverId, tools]) => ({ serverId, tools }))
})

const labelKey = (name: string) => `tools.${name}.label`
const descriptionKey = (name: string) => `tools.${name}.description`

/**
 * The catalog's copy wins, and a tool it does not know yet falls back to what the registry reports:
 * rendering a raw key is the one outcome that tells the user nothing.
 */
const labelOf = (row: ToolInfo) => {
  const key = labelKey(row.name)

  return te(key) ? t(key) : (row.displayName ?? row.name)
}

const descriptionOf = (row: ToolInfo) => {
  const key = descriptionKey(row.name)

  return te(key) ? t(key) : (row.description ?? '')
}

// MCP tools arrive with a handshake, and their copy comes from the server, so only the built-in ones
// are expected in the locale catalogs
const warnMissingCopy = () => {
  if (!import.meta.env.DEV) {
    return
  }

  for (const row of rows.value) {
    if (row.group === 'mcp') {
      continue
    }

    if (!te(labelKey(row.name)) || !te(descriptionKey(row.name))) {
      console.warn(`[tools] no i18n copy for "${row.name}": add tools.${row.name} to the locales`)
    }
  }
}

const loadTools = async () => {
  if (!api) {
    return
  }

  try {
    rows.value = await api.tools.list()
  } catch (cause) {
    error.value = errorText(cause)

    return
  }

  warnMissingCopy()
}

// A server that was still connecting when the page opened shows its tools once it is up
let unsubscribe: (() => void) | undefined

onMounted(() => {
  void loadTools()
  unsubscribe = api?.mcp.onChange(() => void loadTools())
})

onUnmounted(() => unsubscribe?.())

const toggle = (row: ToolInfo, value: unknown) => {
  if (row.locked || typeof value !== 'boolean') {
    return
  }

  // The row answers the click immediately; the main process reads the file on the next run
  row.enabled = value
  void setSetting('toolToggles', { ...appSettings.value.toolToggles, [row.name]: value })
}

const toggleLazy = (value: unknown) => {
  if (typeof value === 'boolean') {
    void setSetting('lazyTools', value)
  }
}

const subagentModelOptions = computed(() => [
  { value: '', label: t('settings.tools.subagentModel.inherit') },
  ...availableModels.value.map((model) => ({
    value: modelValueOf(model),
    label: `${model.providerName}/${model.modelName}`,
  })),
])

// The sub-agent's model. A stored value that no longer resolves — the model was removed, its
// provider disabled — falls back to inherit, and the select shows that rather than a dead entry.
const subagentModelValue = computed(() => {
  const stored = appSettings.value.toolsSubagentModel

  return subagentModelOptions.value.some((option) => option.value === stored) ? stored : ''
})

const setSubagentModel = (value: unknown) => {
  if (typeof value === 'string') {
    void setSetting('toolsSubagentModel', value)
  }
}

const setMaxRounds = (value: unknown) => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    void setSetting('toolMaxRounds', Math.round(value))
  }
}

const setMaxCalls = (value: unknown) => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    void setSetting('toolMaxCalls', Math.round(value))
  }
}

const setMaxExtensions = (value: unknown) => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    void setSetting('toolMaxExtensions', Math.round(value))
  }
}

const revoke = (rule: ApprovalRule) => {
  void setSetting(
    'toolApprovals',
    appSettings.value.toolApprovals.filter(
      (entry) => entry.tool !== rule.tool || entry.arg !== rule.arg,
    ),
  )
}
</script>

<template>
  <SettingsSection
    :title="t('settings.sections.tools.title')"
    :description="t('settings.sections.tools.description')"
  >
    <PNote v-if="error" variant="error" :text="error" />

    <div class="divide-y rounded-lg border bg-background-100">
      <SettingRow
        :label="t('settings.tools.lazy.label')"
        :description="t('settings.tools.lazy.description')"
      >
        <template #default="{ labelId }">
          <PToggle
            :model-value="appSettings.lazyTools"
            :aria-labelledby="labelId"
            @change="toggleLazy"
          />
        </template>
      </SettingRow>
      <SettingRow
        :label="t('settings.tools.subagentModel.label')"
        :description="t('settings.tools.subagentModel.description')"
      >
        <template #default="{ labelId }">
          <PSelect
            class="w-40"
            position="bottom-end"
            :model-value="subagentModelValue"
            :options="subagentModelOptions"
            :aria-labelledby="labelId"
            @update:model-value="setSubagentModel"
          />
        </template>
      </SettingRow>
      <SettingRow
        :label="t('settings.tools.maxRounds.label')"
        :description="t('settings.tools.maxRounds.description')"
      >
        <template #default="{ labelId }">
          <PNumberInput
            :model-value="appSettings.toolMaxRounds"
            :min="1"
            :max="200"
            class="w-40"
            :aria-labelledby="labelId"
            @change="setMaxRounds"
          />
        </template>
      </SettingRow>
      <SettingRow
        :label="t('settings.tools.maxCalls.label')"
        :description="t('settings.tools.maxCalls.description')"
      >
        <template #default="{ labelId }">
          <PNumberInput
            :model-value="appSettings.toolMaxCalls"
            :min="1"
            :max="1000"
            class="w-40"
            :aria-labelledby="labelId"
            @change="setMaxCalls"
          />
        </template>
      </SettingRow>
      <SettingRow
        :label="t('settings.tools.maxExtensions.label')"
        :description="t('settings.tools.maxExtensions.description')"
      >
        <template #default="{ labelId }">
          <PNumberInput
            :model-value="appSettings.toolMaxExtensions"
            :min="0"
            :max="10"
            class="w-40"
            :aria-labelledby="labelId"
            @change="setMaxExtensions"
          />
        </template>
      </SettingRow>
    </div>

    <div class="space-y-2">
      <h3 class="text-xs font-medium text-foreground-secondary">
        {{ t('settings.tools.approvals.title') }}
      </h3>

      <div
        v-if="!appSettings.toolApprovals.length"
        class="rounded-lg border bg-background-100 p-3 text-[13px] text-foreground-secondary"
      >
        {{ t('settings.tools.approvals.empty') }}
      </div>

      <div v-else class="divide-y rounded-lg border bg-background-100">
        <SettingRow
          v-for="rule in appSettings.toolApprovals"
          :key="`${rule.tool}\n${rule.arg}`"
          :label="t('settings.tools.approvals.entry', { tool: rule.tool })"
          :description="rule.arg || t('settings.tools.approvals.entireTool')"
        >
          <template #default>
            <PButton class="text-red-900" variant="ghost" @click="revoke(rule)">
              {{ t('settings.tools.approvals.revoke') }}
            </PButton>
          </template>
        </SettingRow>
      </div>
    </div>

    <div v-for="entry in grouped" :key="entry.group" class="space-y-2">
      <h3 class="text-xs font-medium text-foreground-secondary">
        {{ t(`settings.tools.groups.${entry.group}`) }}
      </h3>

      <div class="divide-y rounded-lg border bg-background-100">
        <SettingRow
          v-for="row in entry.tools"
          :key="row.name"
          :label="labelOf(row)"
          :label-suffix="`(${row.name})`"
          :class="row.enabled ? '' : 'opacity-60'"
          :label-class="row.enabled ? '' : 'line-through'"
          :description="descriptionOf(row)"
        >
          <template #default="{ labelId }">
            <PToggle
              :model-value="row.enabled"
              :disabled="row.locked"
              :aria-labelledby="labelId"
              @change="toggle(row, $event)"
            />
          </template>
        </SettingRow>
      </div>
    </div>

    <div v-if="mcpServers.length" class="space-y-2">
      <h3 class="text-xs font-medium text-foreground-secondary">
        {{ t('settings.tools.groups.mcp') }}
      </h3>

      <div v-for="entry in mcpServers" :key="entry.serverId" class="space-y-2">
        <h4 class="text-xs font-medium text-foreground-secondary">{{ entry.serverId }}</h4>

        <div class="divide-y rounded-lg border bg-background-100">
          <SettingRow
            v-for="row in entry.tools"
            :key="row.name"
            :label="labelOf(row)"
            :description="descriptionOf(row)"
          >
            <template #default="{ labelId }">
              <PToggle
                :model-value="row.enabled"
                :aria-labelledby="labelId"
                @change="toggle(row, $event)"
              />
            </template>
          </SettingRow>
        </div>
      </div>
    </div>
  </SettingsSection>
</template>
