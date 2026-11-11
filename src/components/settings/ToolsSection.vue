<script setup lang="ts">
import type {
  CredentialInfo,
  ProtectorAvailability,
} from '../../../shared/credentials/credentials.js'
import type { ApprovalRule } from '../../../shared/settings/approvals.js'
import type { ToolGroup, ToolInfo } from '../../../shared/tools/tool-catalog.js'
import type { WebSearchProviderId } from '../../../shared/tools/web-search.js'
import { computed, onMounted, ref } from 'vue'
import ITablerPackage from '~icons/tabler/package'
import { modelValueOf } from '../../../shared/chat/chat.js'
import { advisorTurnsBounds, clampAdvisorTurns } from '../../../shared/tools/advisor-context.js'
import { lazySuggestionThreshold } from '../../../shared/tools/tool-catalog.js'
import { toolLimitBounds } from '../../../shared/tools/tool-limits.js'
import {
  defaultWebSearchProvider,
  isWebSearchProvider,
  webSearchCredentialId,
  webSearchNeedsKey,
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
const lazySuggestOpen = ref(false)

const enabledCount = computed(() => rows.value.filter((row) => row.enabled).length)

const credentialEntries = ref<Record<string, CredentialInfo>>({})
const credentialAvailability = ref<ProtectorAvailability>({ available: true })
const searchKeyDraft = ref('')
const searchKeyError = ref('')
const searchKeySaving = ref(false)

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

const searchCredential = computed(
  () => credentialEntries.value[webSearchCredentialId(searchProvider.value)],
)

const searchNeedsKey = computed(() => webSearchNeedsKey(searchProvider.value))

const searchKeyHint = computed(() =>
  t(
    searchProvider.value === 'exa'
      ? 'settings.tools.webSearch.key.exaHint'
      : 'settings.tools.webSearch.key.hint',
  ),
)

const searchKeyPlaceholder = computed(() =>
  searchCredential.value
    ? searchCredential.value.hint
    : t('settings.tools.webSearch.key.placeholder'),
)

const searchKeyringMessage = computed(() => {
  const state = credentialAvailability.value

  if (state.available) {
    return ''
  }

  return t(
    state.reason === 'insecure'
      ? 'settings.providers.keyUnavailableInsecure'
      : 'settings.providers.keyUnavailable',
  )
})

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

const loadsOnDemand = (row: ToolInfo) => appSettings.value.lazyTools && row.enabled && !row.core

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

const refreshSearchCredentials = async () => {
  if (!api) {
    return
  }

  try {
    const status = await api.credentials.status()
    credentialAvailability.value = status.availability
    credentialEntries.value = Object.fromEntries(status.entries.map((entry) => [entry.id, entry]))
  } catch (cause) {
    searchKeyError.value = errorText(cause)
  }
}

/**
 * The one-time offer, made where the count is visible and the switch lives. It waits for the list,
 * never runs once it has been answered either way, and never argues with a switch that is already on.
 */
const suggestLazy = () => {
  if (appSettings.value.lazySuggested || appSettings.value.lazyTools) {
    return
  }

  lazySuggestOpen.value = enabledCount.value > lazySuggestionThreshold
}

const answerLazy = (accept: boolean) => {
  lazySuggestOpen.value = false
  void setSetting('lazySuggested', true)

  if (accept) {
    void setSetting('lazyTools', true)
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
  suggestLazy()
}

// A server that was still connecting when the page opened shows its tools once it is up
let unsubscribe: (() => void) | undefined

onMounted(() => {
  void loadTools()
  void refreshSearchCredentials()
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
  if (typeof value !== 'boolean') {
    return
  }

  void setSetting('lazyTools', value)

  // Working the switch is answering the question: a deliberate "off" must not bring the offer back
  if (!value) {
    void setSetting('lazySuggested', true)
  }
}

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

  searchKeyDraft.value = ''
  searchKeyError.value = ''
  void setSetting('webSearchProvider', value)
}

const saveSearchKey = async () => {
  if (!api) {
    return
  }

  searchKeySaving.value = true
  searchKeyError.value = ''

  try {
    await api.tools.saveSearchKey(searchProvider.value, searchKeyDraft.value.trim())
    searchKeyDraft.value = ''
    await refreshSearchCredentials()
  } catch (cause) {
    searchKeyError.value = errorText(cause)
  } finally {
    searchKeySaving.value = false
  }
}

const clearSearchKey = async () => {
  if (!api) {
    return
  }

  searchKeySaving.value = true
  searchKeyError.value = ''

  try {
    await api.tools.saveSearchKey(searchProvider.value, '')
    searchKeyDraft.value = ''
    await refreshSearchCredentials()
  } catch (cause) {
    searchKeyError.value = errorText(cause)
  } finally {
    searchKeySaving.value = false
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
    :hint="t('settings.sections.tools.hint')"
  >
    <PNote v-if="error" variant="error" :text="error" />

    <div class="divide-y rounded-lg border bg-background-100">
      <SettingRow :label="t('settings.tools.lazy.label')" :hint="t('settings.tools.lazy.hint')">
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
        {{ t('settings.tools.webSearch.title') }}
      </h3>

      <div class="divide-y rounded-lg border bg-background-100">
        <SettingRow
          :label="t('settings.tools.webSearch.provider.label')"
          :hint="t('settings.tools.webSearch.provider.hint')"
        >
          <template #default="{ labelId }">
            <PSelect
              class="w-40"
              position="bottom-end"
              :model-value="searchProvider"
              :options="searchProviderOptions"
              :aria-labelledby="labelId"
              @update:model-value="setSearchProvider"
            />
          </template>
        </SettingRow>

        <div class="space-y-2 p-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="text-sm text-foreground">
                {{ t('settings.tools.webSearch.key.label') }}
              </span>

              <InfoHint :label="t('settings.tools.webSearch.key.label')" :text="searchKeyHint" />
            </div>

            <PButton
              v-if="searchCredential"
              variant="ghost"
              size="xxs"
              :disabled="searchKeySaving"
              @click="clearSearchKey"
            >
              {{ t('settings.tools.webSearch.key.remove') }}
            </PButton>
          </div>

          <div class="flex items-center gap-2">
            <div class="min-w-0 flex-1">
              <PInput
                v-model.trim="searchKeyDraft"
                password
                :disabled="!credentialAvailability.available"
                :placeholder="searchKeyPlaceholder"
                autocomplete="off"
              />
            </div>

            <PButton
              variant="primary"
              :loading="searchKeySaving"
              :disabled="!searchKeyDraft.trim() || !credentialAvailability.available"
              @click="saveSearchKey"
            >
              {{ t('settings.tools.webSearch.key.save') }}
            </PButton>
          </div>

          <p v-if="searchCredential" class="text-xs text-foreground-secondary">
            {{ t('settings.tools.webSearch.key.saved', { hint: searchCredential.hint }) }}
          </p>

          <PNote v-if="searchKeyringMessage" variant="warning" :text="searchKeyringMessage" />
          <PNote v-if="searchKeyError" variant="error" :text="searchKeyError" />
        </div>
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
          :label-class="row.enabled ? '' : 'line-through text-foreground-secondary'"
          :description="descriptionOf(row)"
        >
          <template #badge>
            <PBadge
              v-if="loadsOnDemand(row)"
              variant="gray-subtle"
              :title="t('settings.tools.lazy.badge')"
            >
              <ITablerPackage />
            </PBadge>
          </template>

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
            :label-class="row.enabled ? '' : 'line-through text-foreground-secondary'"
          >
            <template #badge>
              <PBadge
                v-if="loadsOnDemand(row)"
                variant="gray-subtle"
                :title="t('settings.tools.lazy.badge')"
              >
                <ITablerPackage />
              </PBadge>
            </template>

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

    <PModal
      width="460px"
      :model-value="lazySuggestOpen"
      :title="t('settings.tools.lazySuggest.title')"
      :subtitle="t('settings.tools.lazySuggest.description', { count: enabledCount })"
      @update:model-value="answerLazy(false)"
    >
      <template #footer>
        <PButton @click="answerLazy(false)">
          {{ t('settings.tools.lazySuggest.dismiss') }}
        </PButton>

        <PButton variant="primary" @click="answerLazy(true)">
          {{ t('settings.tools.lazySuggest.accept') }}
        </PButton>
      </template>
    </PModal>
  </SettingsSection>
</template>
