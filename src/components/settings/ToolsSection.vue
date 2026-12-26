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
import { computed, markRaw, onMounted, ref, shallowRef } from 'vue'
import ITablerBan from '~icons/tabler/ban'
import ITablerBolt from '~icons/tabler/bolt'
import ITablerPackage from '~icons/tabler/package'
import ITablerRefresh from '~icons/tabler/refresh'
import { chatThinkingLevels, isChatThinkingLevel, modelValueOf } from '../../../shared/chat/chat.js'
import { bestFuzzyScore } from '../../../shared/chat/fuzzy.js'
import { advisorTurnsBounds, clampAdvisorTurns } from '../../../shared/tools/advisor-context.js'
import {
  isToolMode,
  toolModes,
  upFrontSuggestionThreshold,
} from '../../../shared/tools/tool-catalog.js'
import { toolConcurrencyBounds, toolLimitBounds } from '../../../shared/tools/tool-limits.js'
import {
  defaultWebFetchProvider,
  isWebFetchProvider,
  webFetchProviders,
} from '../../../shared/tools/web-fetch.js'
import { webKeyCredentialId } from '../../../shared/tools/web-keys.js'
import {
  defaultWebSearchProvider,
  isWebSearchProvider,
  webSearchProviders,
} from '../../../shared/tools/web-search.js'
import { availableModels, chatCatalog } from '../../composables/chat/catalog.js'
import { useGroupTitle } from '../../composables/settings/use-group-title.js'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import { useToolLabel } from '../../composables/use-tool-label.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import InfoHint from '../common/InfoHint.vue'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'
import ToolModeRow from './ToolModeRow.vue'
import WebProviderSettings from './WebProviderSettings.vue'

// Rows come from the main process's tool registry, so a new tool appears here once its copy exists
// in the locales; the list is read once per visit.

const { t, te } = useI18n()

// Fixed order, so the page does not reshuffle when a tool is added
const groups: ToolGroup[] = ['workspace', 'web', 'app', 'chat']

// The mode toggles mutate row.mode in place and the rows render it, so the list needs deep reactivity
const rows = ref<ToolInfo[]>([])
const error = shallowRef('')

const credentialEntries = shallowRef<Record<string, CredentialInfo>>({})
const credentialAvailability = shallowRef<ProtectorAvailability>({ available: true })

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

/** The vendor's stored key, shared by search and fetch. */
const credentialOf = (provider: WebKeyProviderId) =>
  credentialEntries.value[webKeyCredentialId(provider)]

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

const headingOf = useGroupTitle()

const toolLabel = useToolLabel()

const labelKey = (name: string) => `tools.${name}.label`
const descriptionKey = (name: string) => `tools.${name}.description`

/** Catalog copy wins; a tool the catalog does not know falls back to the registry's own strings. */
const labelOf = (row: ToolInfo) => toolLabel(row.name, row.displayName)

const descriptionOf = (row: ToolInfo) => {
  const key = descriptionKey(row.name)

  return te(key) ? t(key) : (row.description ?? '')
}

const query = shallowRef('')
const term = computed(() => query.value.trim())

const searchFieldsOf = (row: ToolInfo) => [
  labelOf(row),
  descriptionOf(row),
  row.name,
  row.serverId ?? '',
]

const visibleRows = computed(() =>
  term.value
    ? rows.value.filter((row) => bestFuzzyScore(term.value, searchFieldsOf(row)) > 0)
    : rows.value,
)

const noMatch = computed(() => Boolean(term.value) && visibleRows.value.length === 0)

const grouped = computed(() =>
  groups
    .map((group) => ({ group, tools: visibleRows.value.filter((row) => row.group === group) }))
    .filter((entry) => entry.tools.length > 0),
)

const mcpServers = computed(() => {
  const byServer = new Map<string, ToolInfo[]>()

  for (const row of visibleRows.value) {
    if (row.group !== 'mcp' || !row.serverId) {
      continue
    }

    byServer.set(row.serverId, [...(byServer.get(row.serverId) ?? []), row])
  }

  return [...byServer.entries()].map(([serverId, tools]) => ({ serverId, tools }))
})

const modeOptions = computed(() =>
  toolModes.map((mode) => ({ value: mode, label: t(`settings.tools.mode.${mode}`) })),
)

const modeIcons = {
  always: markRaw(ITablerBolt),
  lazy: markRaw(ITablerPackage),
  off: markRaw(ITablerBan),
}

// MCP tools carry the server's own copy, so only built-in tools are expected in the locales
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

let unsubscribe: (() => void) | undefined

onMounted(() => {
  void loadTools()
  void refreshCredentials()
  unsubscribe = api?.mcp.onChange(() => void loadTools())
})

onUnmounted(() => unsubscribe?.())

const storedModeOf = (row: ToolInfo) => appSettings.value.toolToggles[row.name] ?? row.defaultMode

/** A choice matching the module default follows a later change to it; off is the exception. */
const putMode = (toggles: Record<string, ToolMode>, row: ToolInfo, mode: ToolMode) => {
  // Off is a capability decision, so it is kept even when it matches the default: an agent can still
  // override it, and the picker says so instead of hiding the choice
  if (mode === row.defaultMode && mode !== 'off') {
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

  // A rejected write rolls the setting back, so re-read rather than keep the clicked value
  if (storedModeOf(row) !== value) {
    await loadTools()
  }
}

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

// A stored value that no longer resolves (model removed, provider disabled) falls back to inherit.
const knownModel = (stored: string) =>
  modelOptions.value.some((option) => option.value === stored) ? stored : ''

const subagentModelValue = computed(() => knownModel(appSettings.value.toolsSubagentModel))
const advisorModelValue = computed(() => knownModel(appSettings.value.toolsAdvisorModel))

// Leaving the model empty follows the chat's model, which is per conversation, so the full scale is
// offered and the request clamps to whatever model it lands on.
const effortOptionsOf = (modelValue: string) => {
  const model = availableModels.value.find((entry) => modelValueOf(entry) === modelValue)
  const levels = model ? model.thinkingLevels : chatThinkingLevels
  const labels = model?.thinkingLevelLabels ?? {}

  return [
    { value: '', label: t('settings.tools.effort.auto') },
    ...levels.map((level) => ({
      value: level,
      label: labels[level] ?? level.charAt(0).toUpperCase() + level.slice(1),
    })),
  ]
}

const subagentEffortOptions = computed(() => effortOptionsOf(subagentModelValue.value))
const advisorEffortOptions = computed(() => effortOptionsOf(advisorModelValue.value))

const effortValueOf = (stored: string, options: readonly { value: string }[]) =>
  options.some((option) => option.value === stored) ? stored : ''

const subagentEffortValue = computed(() =>
  effortValueOf(appSettings.value.toolsSubagentEffort, subagentEffortOptions.value),
)
const advisorEffortValue = computed(() =>
  effortValueOf(appSettings.value.toolsAdvisorEffort, advisorEffortOptions.value),
)

const setSideEffort = (key: 'toolsSubagentEffort' | 'toolsAdvisorEffort', value: unknown) => {
  if (typeof value === 'string' && (value === '' || isChatThinkingLevel(value))) {
    void setSetting(key, value)
  }
}
const titleModelValue = computed(() => knownModel(appSettings.value.toolsTitleModel))
const suggestionModelValue = computed(() => knownModel(appSettings.value.toolsSuggestionModel))

const imageModelOptions = computed(() => [
  { value: '', label: t('settings.tools.imageModel.auto') },
  ...(chatCatalog.value.imageModels ?? [])
    .filter((model) => model.available)
    .map((model) => ({
      value: modelValueOf(model),
      label: `${model.providerName}/${model.modelName}`,
    })),
])

const imageModelValue = computed(() =>
  imageModelOptions.value.some((option) => option.value === appSettings.value.toolsImageModel)
    ? appSettings.value.toolsImageModel
    : '',
)

const decisionModelOptions = computed(() => [
  { value: '', label: t('settings.tools.decisionModel.auto') },
  ...(chatCatalog.value.decisionModels ?? [])
    .filter((model) => model.available)
    .map((model) => ({
      value: modelValueOf(model),
      label: `${model.providerName}/${model.modelName}`,
    })),
])

const decisionModelValue = computed(() =>
  decisionModelOptions.value.some((option) => option.value === appSettings.value.toolsDecisionModel)
    ? appSettings.value.toolsDecisionModel
    : '',
)

const setModelSetting = (
  key:
    | 'toolsTitleModel'
    | 'toolsSuggestionModel'
    | 'toolsSubagentModel'
    | 'toolsAdvisorModel'
    | 'toolsImageModel'
    | 'toolsDecisionModel',
  value: unknown,
) => {
  if (typeof value === 'string') {
    void setSetting(key, value)
  }
}

const setAutoTitles = (value: unknown) => {
  void setSetting('toolsAutoTitles', Boolean(value))
}

const setFollowUpSuggestions = (value: unknown) => {
  void setSetting('toolsFollowUpSuggestions', Boolean(value))
}

const setAdvisorTurns = (value: unknown) => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    void setSetting('toolsAdvisorTurns', clampAdvisorTurns(value))
  }
}

const setToolLimitsEnabled = (value: unknown) => {
  void setSetting('toolLimitsEnabled', Boolean(value))
}

const setToolLimit = (
  key: 'toolMaxRounds' | 'toolMaxCalls' | 'toolMaxExtensions',
  value: unknown,
) => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    void setSetting(key, Math.round(value))
  }
}

const setToolMaxConcurrency = (value: unknown) => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    void setSetting('toolMaxConcurrency', Math.round(value))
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

// Both handlers let a failure through: the block that called them shows its own message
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
    <template #actions>
      <InfoHint
        :label="t('settings.tools.bulk.label')"
        :text="t('settings.tools.bulk.description')"
      />

      <PButton
        icon-only
        variant="ghost"
        :title="t('settings.tools.bulk.always')"
        :aria-label="t('settings.tools.bulk.always')"
        @click="setAll('always')"
      >
        <ITablerBolt />
      </PButton>
      <PButton
        icon-only
        variant="ghost"
        :title="t('settings.tools.bulk.lazy')"
        :aria-label="t('settings.tools.bulk.lazy')"
        @click="setAll('lazy')"
      >
        <ITablerPackage />
      </PButton>
      <PButton
        icon-only
        variant="ghost"
        :title="t('settings.tools.bulk.reset')"
        :aria-label="t('settings.tools.bulk.reset')"
        @click="resetModes"
      >
        <ITablerRefresh />
      </PButton>
    </template>

    <template #search>
      <PInputSearch
        v-model="query"
        :placeholder="t('settings.tools.search')"
        :aria-label="t('settings.tools.search')"
      />
    </template>

    <PAlert v-if="error" variant="error" :text="error" />

    <div v-if="!term" class="space-y-2">
      <h3 class="text-xs text-foreground-secondary">
        {{ t('settings.tools.models.title') }}
      </h3>

      <div class="divide-y rounded-lg border bg-background-100">
        <SettingRow
          :label="t('settings.tools.followUpSuggestions.label')"
          :hint="t('settings.tools.followUpSuggestions.hint')"
        >
          <template #default="{ labelId }">
            <div class="flex items-center gap-2">
              <PSwitch
                :model-value="appSettings.toolsFollowUpSuggestions"
                :aria-labelledby="labelId"
                @change="setFollowUpSuggestions"
              />

              <PSelect
                class="w-40"
                filterable
                position="bottom-end"
                :disabled="!appSettings.toolsFollowUpSuggestions"
                :aria-label="t('settings.tools.followUpSuggestions.model.label')"
                :model-value="suggestionModelValue"
                :options="modelOptions"
                @update:model-value="(value) => setModelSetting('toolsSuggestionModel', value)"
              />
            </div>
          </template>
        </SettingRow>

        <SettingRow
          :label="t('settings.tools.autoTitles.label')"
          :hint="t('settings.tools.autoTitles.hint')"
        >
          <template #default="{ labelId }">
            <div class="flex items-center gap-2">
              <PSwitch
                :model-value="appSettings.toolsAutoTitles"
                :aria-labelledby="labelId"
                @change="setAutoTitles"
              />

              <PSelect
                class="w-40"
                filterable
                position="bottom-end"
                :disabled="!appSettings.toolsAutoTitles"
                :aria-label="t('settings.tools.titleModel.label')"
                :model-value="titleModelValue"
                :options="modelOptions"
                @update:model-value="(value) => setModelSetting('toolsTitleModel', value)"
              />
            </div>
          </template>
        </SettingRow>

        <SettingRow
          :label="t('settings.tools.imageModel.label')"
          :hint="t('settings.tools.imageModel.hint')"
        >
          <template #default="{ labelId }">
            <PSelect
              class="w-40"
              filterable
              position="bottom-end"
              :model-value="imageModelValue"
              :options="imageModelOptions"
              :aria-labelledby="labelId"
              @update:model-value="(value) => setModelSetting('toolsImageModel', value)"
            />
          </template>
        </SettingRow>

        <SettingRow
          :label="t('settings.tools.decisionModel.label')"
          :hint="t('settings.tools.decisionModel.hint')"
        >
          <template #default="{ labelId }">
            <PSelect
              class="w-40"
              filterable
              position="bottom-end"
              :model-value="decisionModelValue"
              :options="decisionModelOptions"
              :aria-labelledby="labelId"
              @update:model-value="(value) => setModelSetting('toolsDecisionModel', value)"
            />
          </template>
        </SettingRow>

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
          :label="t('settings.tools.subagentEffort.label')"
          :hint="t('settings.tools.subagentEffort.hint')"
        >
          <template #default="{ labelId }">
            <PSelect
              class="w-40"
              position="bottom-end"
              :model-value="subagentEffortValue"
              :options="subagentEffortOptions"
              :aria-labelledby="labelId"
              @update:model-value="(value) => setSideEffort('toolsSubagentEffort', value)"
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
          :label="t('settings.tools.advisorEffort.label')"
          :hint="t('settings.tools.advisorEffort.hint')"
        >
          <template #default="{ labelId }">
            <PSelect
              class="w-40"
              position="bottom-end"
              :model-value="advisorEffortValue"
              :options="advisorEffortOptions"
              :aria-labelledby="labelId"
              @update:model-value="(value) => setSideEffort('toolsAdvisorEffort', value)"
            />
          </template>
        </SettingRow>
      </div>
    </div>

    <div v-if="!term" class="space-y-2">
      <h3 class="text-xs text-foreground-secondary">
        {{ t('settings.tools.budget.title') }}
      </h3>

      <div class="divide-y rounded-lg border bg-background-100">
        <SettingRow :label="t('settings.tools.limitsEnabled.label')">
          <template #default="{ labelId }">
            <PSwitch
              :model-value="appSettings.toolLimitsEnabled"
              :aria-labelledby="labelId"
              @change="setToolLimitsEnabled"
            />
          </template>
        </SettingRow>
        <SettingRow
          :label="t('settings.tools.maxRounds.label')"
          :hint="t('settings.tools.maxRounds.hint')"
        >
          <template #default="{ labelId }">
            <PInputNumber
              :model-value="appSettings.toolMaxRounds"
              :min="toolLimitBounds.maxRounds.min"
              :max="toolLimitBounds.maxRounds.max"
              :disabled="!appSettings.toolLimitsEnabled"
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
            <PInputNumber
              :model-value="appSettings.toolMaxCalls"
              :min="toolLimitBounds.maxCalls.min"
              :max="toolLimitBounds.maxCalls.max"
              :disabled="!appSettings.toolLimitsEnabled"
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
            <PInputNumber
              :model-value="appSettings.toolMaxExtensions"
              :min="toolLimitBounds.maxExtensions.min"
              :max="toolLimitBounds.maxExtensions.max"
              :disabled="!appSettings.toolLimitsEnabled"
              class="w-40"
              :aria-labelledby="labelId"
              @change="(value) => setToolLimit('toolMaxExtensions', value)"
            />
          </template>
        </SettingRow>
        <SettingRow
          :label="t('settings.tools.maxConcurrency.label')"
          :hint="t('settings.tools.maxConcurrency.hint')"
        >
          <template #default="{ labelId }">
            <PInputNumber
              :model-value="appSettings.toolMaxConcurrency"
              :min="toolConcurrencyBounds.min"
              :max="toolConcurrencyBounds.max"
              class="w-40"
              :aria-labelledby="labelId"
              @change="setToolMaxConcurrency"
            />
          </template>
        </SettingRow>
        <SettingRow
          :label="t('settings.tools.advisorTurns.label')"
          :hint="t('settings.tools.advisorTurns.hint')"
        >
          <template #default="{ labelId }">
            <PInputNumber
              :model-value="appSettings.toolsAdvisorTurns"
              :min="advisorTurnsBounds.min"
              :max="advisorTurnsBounds.max"
              class="w-40"
              :aria-labelledby="labelId"
              @change="setAdvisorTurns"
            />
          </template>
        </SettingRow>
      </div>
    </div>

    <div v-if="!term" class="space-y-2">
      <h3 class="text-xs text-foreground-secondary">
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

    <div v-if="!term" class="space-y-2">
      <h3 class="text-xs text-foreground-secondary">
        {{ t('settings.tools.approvals.title') }}
      </h3>

      <div
        v-if="appSettings.toolApprovals.length"
        class="divide-y rounded-lg border bg-background-100"
      >
        <SettingRow
          v-for="rule in appSettings.toolApprovals"
          :key="`${rule.tool}\n${rule.arg}`"
          :label="t('settings.tools.approvals.entry', { tool: toolLabel(rule.tool) })"
          :description="rule.arg || t('settings.tools.approvals.entireTool')"
        >
          <template #default>
            <PButton class="text-red-900" variant="ghost" @click="revoke(rule)">
              {{ t('settings.tools.approvals.revoke') }}
            </PButton>
          </template>
        </SettingRow>
      </div>

      <div
        v-else
        class="rounded-lg border bg-background-100 p-3 text-[13px] text-foreground-secondary"
      >
        {{ t('settings.tools.approvals.empty') }}
      </div>
    </div>

    <PAlert
      v-if="!term && upFrontCount > upFrontSuggestionThreshold"
      variant="warning"
      :text="
        t('settings.tools.upFrontNote', {
          count: upFrontCount,
          limit: upFrontSuggestionThreshold,
        })
      "
    />

    <div v-for="entry in grouped" :key="entry.group" class="space-y-2">
      <h3 class="text-xs text-foreground-secondary">
        {{ headingOf(t(`settings.tools.groups.${entry.group}`), entry.tools.length) }}
      </h3>

      <div class="divide-y rounded-lg border bg-background-100">
        <ToolModeRow
          v-for="row in entry.tools"
          :key="row.name"
          :row="row"
          :label="labelOf(row)"
          :description="descriptionOf(row)"
          :options="modeOptions"
          :icons="modeIcons"
          show-name
          @set-mode="(value) => setMode(row, value)"
        />
      </div>
    </div>

    <PCollapseGroup v-if="mcpServers.length" :key="term ? 'search' : 'all'" class="border-t-0">
      <PCollapse
        :heading="t('settings.tools.groups.mcp')"
        expand
        class="border-b-0 text-xs text-foreground-secondary"
        :style="{
          '--collapse-padding': '0.25rem',
          '--collapse-font-size': '0.75rem',
          '--collapse-font-weight': '400',
        }"
      >
        <div class="space-y-2 pb-2">
          <div v-for="entry in mcpServers" :key="entry.serverId" class="space-y-2">
            <h4 class="text-xs text-foreground-secondary">{{ entry.serverId }}</h4>

            <div class="divide-y rounded-lg border bg-background-100">
              <ToolModeRow
                v-for="row in entry.tools"
                :key="row.name"
                :row="row"
                :label="labelOf(row)"
                :description="descriptionOf(row)"
                :options="modeOptions"
                :icons="modeIcons"
                @set-mode="(value) => setMode(row, value)"
              />
            </div>
          </div>
        </div>
      </PCollapse>
    </PCollapseGroup>

    <PAlert v-if="noMatch" :text="t('settings.tools.noMatch')" />
  </SettingsSection>
</template>
