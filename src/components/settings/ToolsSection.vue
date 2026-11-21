<script setup lang="ts">
import type {
  CredentialInfo,
  ProtectorAvailability,
} from '../../../shared/credentials/credentials.js'
import type { ApprovalRule } from '../../../shared/settings/approvals.js'
import type { ToolGroup, ToolInfo, ToolMode } from '../../../shared/tools/tool-catalog.js'
import type { WebFetchProviderId } from '../../../shared/tools/web-fetch.js'
import type { WebKeyProviderId } from '../../../shared/tools/web-keys.js'
import type { WebSearchProviderId } from '../../../shared/tools/web-search.js'
import { computed, markRaw, onMounted, ref } from 'vue'
import ITablerBan from '~icons/tabler/ban'
import ITablerBolt from '~icons/tabler/bolt'
import ITablerPackage from '~icons/tabler/package'
import ITablerRefresh from '~icons/tabler/refresh'
import { modelValueOf } from '../../../shared/chat/chat.js'
import { advisorTurnsBounds, clampAdvisorTurns } from '../../../shared/tools/advisor-context.js'
import {
  isToolMode,
  toolModes,
  upFrontSuggestionThreshold,
} from '../../../shared/tools/tool-catalog.js'
import { toolLimitBounds } from '../../../shared/tools/tool-limits.js'
import {
  defaultWebFetchProvider,
  isWebFetchProvider,
  webFetchProviders,
} from '../../../shared/tools/web-fetch.js'
import { webKeyCredentialIds } from '../../../shared/tools/web-keys.js'
import {
  defaultWebSearchProvider,
  isWebSearchProvider,
  webSearchProviders,
} from '../../../shared/tools/web-search.js'
import { availableModels } from '../../composables/chat/catalog.js'
import { useGroupTitle } from '../../composables/settings/use-group-title.js'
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
const groups: ToolGroup[] = ['workspace', 'web', 'app', 'chat']

const rows = ref<ToolInfo[]>([])
const error = ref('')

const credentialEntries = ref<Record<string, CredentialInfo>>({})
const credentialAvailability = ref<ProtectorAvailability>({ available: true })

const searchProvider = computed<WebSearchProviderId>(() =>
  isWebSearchProvider(appSettings.value.webSearchProvider)
    ? appSettings.value.webSearchProvider
    : defaultWebSearchProvider,
)

const searchProviderOptions = computed(() =>
  webSearchProviders.map((provider) => ({
    value: provider,
    label: t(`settings.tools.webSearch.providers.${provider}`),
  })),
)

/** The entry a vendor's key is in: the shared one, or the per-tool one an older build wrote. */
const credentialOf = (provider: WebKeyProviderId) =>
  webKeyCredentialIds(provider)
    .map((id) => credentialEntries.value[id])
    .find(Boolean)

const searchCredential = computed(() => credentialOf(searchProvider.value))

const searchKeyHint = computed(() =>
  t(
    searchProvider.value === 'exa'
      ? 'settings.tools.webSearch.key.exaHint'
      : 'settings.tools.webSearch.key.hint',
  ),
)

const fetchProvider = computed<WebFetchProviderId>(() =>
  isWebFetchProvider(appSettings.value.webFetchProvider)
    ? appSettings.value.webFetchProvider
    : defaultWebFetchProvider,
)

const fetchProviderOptions = computed(() =>
  webFetchProviders.map((provider) => ({
    value: provider,
    label: t(`settings.tools.webFetch.providers.${provider}`),
  })),
)

const fetchCredential = computed(() => credentialOf(fetchProvider.value))

// One key per vendor: when both tools name the same one, the fetch row says so instead of asking again
const fetchSharesSearchKey = computed(() => fetchProvider.value === searchProvider.value)

const fetchKeyNote = computed(() =>
  fetchSharesSearchKey.value ? t('settings.tools.webFetch.key.shared') : '',
)

const fetchKeyHint = computed(() =>
  t(
    fetchProvider.value === 'jina'
      ? 'settings.tools.webFetch.key.jinaHint'
      : 'settings.tools.webFetch.key.hint',
  ),
)

const grouped = computed(() =>
  groups
    .map((group) => ({ group, tools: rows.value.filter((row) => row.group === group) }))
    .filter((entry) => entry.tools.length > 0),
)

const headingOf = useGroupTitle()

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

const modeOptions = computed(() =>
  toolModes.map((mode) => ({ value: mode, label: t(`settings.tools.mode.${mode}`) })),
)

// The three glyphs the rows and the bulk buttons share: loaded up front, stowed until searched, gone
const modeIcons = {
  always: markRaw(ITablerBolt),
  lazy: markRaw(ITablerPackage),
  off: markRaw(ITablerBan),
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

const refreshCredentials = async () => {
  if (!api) {
    return
  }

  try {
    const status = await api.credentials.status()
    credentialAvailability.value = status.availability
    credentialEntries.value = Object.fromEntries(status.entries.map((entry) => [entry.id, entry]))
  } catch (cause) {
    error.value = errorText(cause)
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
  void refreshCredentials()
  unsubscribe = api?.mcp.onChange(() => void loadTools())
})

onUnmounted(() => unsubscribe?.())

/** A row's stored override, or the module default when it has none. */
const storedModeOf = (row: ToolInfo) => appSettings.value.toolToggles[row.name] ?? row.defaultMode

/**
 * Records one row's choice in place. A choice that matches the module default is not written at all:
 * the tool then follows a later change to that default instead of freezing today's value.
 */
const putMode = (toggles: Record<string, ToolMode>, row: ToolInfo, mode: ToolMode) => {
  if (mode === row.defaultMode) {
    delete toggles[row.name]
    return
  }

  toggles[row.name] = mode
}

const setMode = async (row: ToolInfo, value: unknown) => {
  if (row.locked || !isToolMode(value)) {
    return
  }

  const toggles = { ...appSettings.value.toolToggles }
  putMode(toggles, row, value)
  // The row answers the click immediately; the main process reads the file on the next run
  row.mode = value
  await setSetting('toolToggles', toggles)

  // A rejected write rolls the setting back, and the row would keep showing what was clicked
  if (storedModeOf(row) !== value) {
    await loadTools()
  }
}

/** One write for the whole list: a locked tool keeps its mode, since the main process ignores it anyway. */
const setAll = async (mode: ToolMode) => {
  const toggles = { ...appSettings.value.toolToggles }
  const targets = rows.value.filter((row) => !row.locked)

  for (const row of targets) {
    putMode(toggles, row, mode)
    row.mode = mode
  }

  await setSetting('toolToggles', toggles)

  if (targets.some((row) => storedModeOf(row) !== mode)) {
    await loadTools()
  }
}

/** Dropping the overrides is the only way back to what each tool thinks of itself, so the list is re-read. */
const resetModes = async () => {
  await setSetting('toolToggles', {})
  await loadTools()
}

const upFrontCount = computed(() => rows.value.filter((row) => row.mode === 'always').length)

const modelOptions = computed(() => [
  { value: '', label: t('settings.modelInherit') },
  ...availableModels.value.map((model) => ({
    value: modelValueOf(model),
    label: `${model.providerName}/${model.modelName}`,
  })),
])

// A stored value that no longer resolves — the model was removed, its provider disabled — falls
// back to inherit, and the select shows that rather than a dead entry.
const knownModel = (stored: string) =>
  modelOptions.value.some((option) => option.value === stored) ? stored : ''

const subagentModelValue = computed(() => knownModel(appSettings.value.toolsSubagentModel))
const advisorModelValue = computed(() => knownModel(appSettings.value.toolsAdvisorModel))

const setModelSetting = (key: 'toolsSubagentModel' | 'toolsAdvisorModel', value: unknown) => {
  if (typeof value === 'string') {
    void setSetting(key, value)
  }
}

const setAdvisorTurns = (value: unknown) => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    void setSetting('toolsAdvisorTurns', clampAdvisorTurns(value))
  }
}

const setToolLimit = (
  key: 'toolMaxRounds' | 'toolMaxCalls' | 'toolMaxExtensions',
  value: unknown,
) => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    void setSetting(key, Math.round(value))
  }
}

const setSearchProvider = (value: unknown) => {
  if (typeof value !== 'string' || !isWebSearchProvider(value)) {
    return
  }

  void setSetting('webSearchProvider', value)
}

const setFetchProvider = (value: unknown) => {
  if (typeof value !== 'string' || !isWebFetchProvider(value)) {
    return
  }

  void setSetting('webFetchProvider', value)
}

// Both handlers let the failure through: the block that called them shows its own message
const saveSearchKey = async (apiKey: string) => {
  if (!api) {
    return
  }

  await api.tools.saveSearchKey(searchProvider.value, apiKey)
  await refreshCredentials()
}

const saveFetchKey = async (apiKey: string) => {
  if (!api) {
    return
  }

  await api.tools.saveFetchKey(fetchProvider.value, apiKey)
  await refreshCredentials()
}

// An empty key is how the main process removes one
const clearSearchKey = () => saveSearchKey('')
const clearFetchKey = () => saveFetchKey('')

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
    :hint="t('settings.sections.tools.hint')"
  >
    <PNote v-if="error" variant="error" :text="error" />

    <div class="divide-y rounded-lg border bg-background-100">
      <SettingRow
        :label="t('settings.tools.subagentModel.label')"
        :hint="t('settings.tools.subagentModel.hint')"
      >
        <template #default="{ labelId }">
          <PSelect
            class="w-40"
            filterable
            position="bottom-end"
            :model-value="subagentModelValue"
            :options="modelOptions"
            :aria-labelledby="labelId"
            @update:model-value="(value) => setModelSetting('toolsSubagentModel', value)"
          />
        </template>
      </SettingRow>
      <SettingRow
        :label="t('settings.tools.advisorModel.label')"
        :hint="t('settings.tools.advisorModel.hint')"
      >
        <template #default="{ labelId }">
          <PSelect
            class="w-40"
            filterable
            position="bottom-end"
            :model-value="advisorModelValue"
            :options="modelOptions"
            :aria-labelledby="labelId"
            @update:model-value="(value) => setModelSetting('toolsAdvisorModel', value)"
          />
        </template>
      </SettingRow>
      <SettingRow
        :label="t('settings.tools.advisorTurns.label')"
        :hint="t('settings.tools.advisorTurns.hint')"
      >
        <template #default="{ labelId }">
          <PNumberInput
            :model-value="appSettings.toolsAdvisorTurns"
            :min="advisorTurnsBounds.min"
            :max="advisorTurnsBounds.max"
            class="w-40"
            :aria-labelledby="labelId"
            @change="setAdvisorTurns"
          />
        </template>
      </SettingRow>
      <SettingRow
        :label="t('settings.tools.maxRounds.label')"
        :hint="t('settings.tools.maxRounds.hint')"
      >
        <template #default="{ labelId }">
          <PNumberInput
            :model-value="appSettings.toolMaxRounds"
            :min="toolLimitBounds.maxRounds.min"
            :max="toolLimitBounds.maxRounds.max"
            class="w-40"
            :aria-labelledby="labelId"
            @change="(value) => setToolLimit('toolMaxRounds', value)"
          />
        </template>
      </SettingRow>
      <SettingRow
        :label="t('settings.tools.maxCalls.label')"
        :hint="t('settings.tools.maxCalls.hint')"
      >
        <template #default="{ labelId }">
          <PNumberInput
            :model-value="appSettings.toolMaxCalls"
            :min="toolLimitBounds.maxCalls.min"
            :max="toolLimitBounds.maxCalls.max"
            class="w-40"
            :aria-labelledby="labelId"
            @change="(value) => setToolLimit('toolMaxCalls', value)"
          />
        </template>
      </SettingRow>
      <SettingRow
        :label="t('settings.tools.maxExtensions.label')"
        :hint="t('settings.tools.maxExtensions.hint')"
      >
        <template #default="{ labelId }">
          <PNumberInput
            :model-value="appSettings.toolMaxExtensions"
            :min="toolLimitBounds.maxExtensions.min"
            :max="toolLimitBounds.maxExtensions.max"
            class="w-40"
            :aria-labelledby="labelId"
            @change="(value) => setToolLimit('toolMaxExtensions', value)"
          />
        </template>
      </SettingRow>
    </div>

    <div class="space-y-2">
      <h3 class="text-xs font-medium text-foreground-secondary">
        {{ t('settings.tools.web.title') }}
      </h3>

      <div class="divide-y rounded-lg border bg-background-100">
        <WebProviderSettings
          :provider-label="t('settings.tools.webSearch.provider.label')"
          :provider-hint="t('settings.tools.webSearch.provider.hint')"
          :options="searchProviderOptions"
          :provider="searchProvider"
          :key-label="t('settings.tools.webSearch.key.label')"
          :key-hint="searchKeyHint"
          :key-placeholder="t('settings.tools.webSearch.key.placeholder')"
          :show-key="true"
          :credential="searchCredential"
          :availability="credentialAvailability"
          :save-key="saveSearchKey"
          :clear-key="clearSearchKey"
          :save-label="t('settings.tools.webSearch.key.save')"
          :remove-label="t('settings.tools.webSearch.key.remove')"
          @update:provider="setSearchProvider"
        />

        <WebProviderSettings
          :provider-label="t('settings.tools.webFetch.provider.label')"
          :provider-hint="t('settings.tools.webFetch.provider.hint')"
          :options="fetchProviderOptions"
          :provider="fetchProvider"
          :key-label="t('settings.tools.webFetch.key.label')"
          :key-hint="fetchKeyHint"
          :key-placeholder="t('settings.tools.webFetch.key.placeholder')"
          :show-key="fetchProvider !== 'local'"
          :note="fetchKeyNote"
          :credential="fetchCredential"
          :availability="credentialAvailability"
          :save-key="saveFetchKey"
          :clear-key="clearFetchKey"
          :save-label="t('settings.tools.webFetch.key.save')"
          :remove-label="t('settings.tools.webFetch.key.remove')"
          @update:provider="setFetchProvider"
        />
      </div>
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

    <div class="divide-y rounded-lg border bg-background-100">
      <SettingRow
        :label="t('settings.tools.bulk.label')"
        :description="t('settings.tools.bulk.description')"
      >
        <template #default>
          <PButton
            icon
            size="sm"
            variant="ghost"
            :title="t('settings.tools.bulk.always')"
            :aria-label="t('settings.tools.bulk.always')"
            @click="setAll('always')"
          >
            <ITablerBolt class="size-4" />
          </PButton>
          <PButton
            icon
            size="sm"
            variant="ghost"
            :title="t('settings.tools.bulk.lazy')"
            :aria-label="t('settings.tools.bulk.lazy')"
            @click="setAll('lazy')"
          >
            <ITablerPackage class="size-4" />
          </PButton>
          <PButton
            icon
            size="sm"
            variant="ghost"
            :title="t('settings.tools.bulk.reset')"
            :aria-label="t('settings.tools.bulk.reset')"
            @click="resetModes"
          >
            <ITablerRefresh class="size-4" />
          </PButton>
        </template>
      </SettingRow>
    </div>

    <PNote
      v-if="upFrontCount > upFrontSuggestionThreshold"
      variant="warning"
      :text="
        t('settings.tools.upFrontNote', {
          count: upFrontCount,
          limit: upFrontSuggestionThreshold,
        })
      "
    />

    <div v-for="entry in grouped" :key="entry.group" class="space-y-2">
      <h3 class="text-xs font-medium text-foreground-secondary">
        {{ headingOf(t(`settings.tools.groups.${entry.group}`), entry.tools.length) }}
      </h3>

      <div class="divide-y rounded-lg border bg-background-100">
        <SettingRow
          v-for="row in entry.tools"
          :key="row.name"
          :label="labelOf(row)"
          :label-suffix="`(${row.name})`"
          :label-class="row.mode === 'off' ? 'line-through text-foreground-secondary' : ''"
          :description="descriptionOf(row)"
        >
          <template #default="{ labelId }">
            <PToggleButtonGroup
              :multiple="false"
              size="xs"
              :options="modeOptions"
              :model-value="row.mode"
              :disabled="row.locked"
              :aria-labelledby="labelId"
              @change="(value) => setMode(row, value)"
            >
              <PToggleButton
                v-for="option in modeOptions"
                :key="option.value"
                :value="option.value"
                icon
                :title="option.label"
                :aria-label="option.label"
              >
                <component :is="modeIcons[option.value]" class="size-3.5" />
              </PToggleButton>
            </PToggleButtonGroup>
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
            :label-class="row.mode === 'off' ? 'line-through text-foreground-secondary' : ''"
          >
            <template #default="{ labelId }">
              <PToggleButtonGroup
                :multiple="false"
                size="xs"
                :options="modeOptions"
                :model-value="row.mode"
                :disabled="row.locked"
                :aria-labelledby="labelId"
                @change="(value) => setMode(row, value)"
              >
                <PToggleButton
                  v-for="option in modeOptions"
                  :key="option.value"
                  :value="option.value"
                  icon
                  :title="option.label"
                  :aria-label="option.label"
                >
                  <component :is="modeIcons[option.value]" class="size-3.5" />
                </PToggleButton>
              </PToggleButtonGroup>
            </template>
          </SettingRow>
        </div>
      </div>
    </div>
  </SettingsSection>
</template>
