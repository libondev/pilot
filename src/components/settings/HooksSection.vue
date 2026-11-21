<script setup lang="ts">
import type {
  CommonHookHandler,
  HookConfig,
  HookEvent,
  HookMatcherGroup,
  HookView,
} from '../../../shared/hooks/types.js'
import type { DeepReadonly } from 'vue'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { isHookHandlerComplete } from '../../../shared/hooks/fields.js'
import { chatContainers, refreshChatState } from '../../composables/chat/state.js'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import {
  clearHookRecords,
  hookLastNotice,
  hookLastRecord,
  hooks,
  hooksError,
  hooksLoading,
  refreshHooks,
  saveUserHooks,
  testHook,
  trustHookRoot,
  untrustHookRoot,
} from '../../composables/use-hooks.js'
import HookEditorModal from './HookEditorModal.vue'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'

const { t } = useI18n()
const draft = ref<HookConfig>({ version: 1, hooks: {} })
const localError = ref('')
const busy = ref(false)
const editorOpen = ref(false)
const editorIsNew = ref(false)
const editorOrigin = ref<HookEvent | null>(null)
const editorDraft = ref<{ event: HookEvent; group: HookMatcherGroup }>({
  event: 'PreToolUse',
  group: { id: '', source: 'user', hooks: [] },
})

type HookRow = DeepReadonly<HookView>
type EditorDraft = { event: HookEvent; group: HookMatcherGroup }

let hydrating = false
let saveTimer: ReturnType<typeof setTimeout> | undefined
let lastSaved = ''
/** The draft moved while a save was in flight; it has to run once more when that one lands. */
let pendingSave = false

const configFromViews = (views: readonly HookRow[]): HookConfig => {
  const config: HookConfig = { version: 1, hooks: {} }

  for (const view of views) {
    if (view.source !== 'user') {
      continue
    }

    const groups = (config.hooks[view.event] ??= [])
    let group = groups.find((entry) => entry.id === view.id)

    if (!group) {
      group = {
        id: view.id,
        source: 'user',
        hooks: [],
        ...(view.matcher ? { matcher: view.matcher } : {}),
      }
      groups.push(group)
    }

    group.hooks.push(view.handler as CommonHookHandler)
  }

  return config
}

const hydrate = () => {
  hydrating = true
  draft.value = configFromViews(hooks.value.hooks)
  lastSaved = JSON.stringify(draft.value)
  hydrating = false
}

const persist = async () => {
  const json = JSON.stringify(draft.value)

  if (json === lastSaved) {
    return
  }

  // Dropping the edit instead of queueing it is how a form loses what the user just typed
  if (busy.value) {
    pendingSave = true
    return
  }

  localError.value = ''
  busy.value = true

  try {
    await saveUserHooks(JSON.parse(json) as HookConfig)
    lastSaved = json
    await refreshHooks()

    // Hydrating would replace a draft that moved again while this save was running
    if (!pendingSave) {
      hydrate()
    }
  } catch (cause) {
    localError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = false

    if (pendingSave) {
      pendingSave = false
      void persist()
    }
  }
}

watch(
  draft,
  () => {
    if (hydrating) {
      return
    }

    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => void persist(), 300)
  },
  { deep: true, flush: 'sync' },
)

onUnmounted(() => clearTimeout(saveTimer))

const userEntries = computed(() =>
  Object.entries(draft.value.hooks).flatMap(([event, groups]) =>
    (groups ?? []).map((group, index) => ({ event: event as HookEvent, group, index })),
  ),
)

const otherViews = computed(() => hooks.value.hooks.filter((view) => view.source !== 'user'))

const createDraft = (): EditorDraft => ({
  event: 'PreToolUse',
  group: {
    id: crypto.randomUUID(),
    source: 'user',
    hooks: [{ type: 'command', command: '' }],
  },
})

const addHook = () => {
  editorDraft.value = createDraft()
  editorOrigin.value = null
  editorIsNew.value = true
  editorOpen.value = true
}

const editHook = (event: HookEvent, group: HookMatcherGroup) => {
  editorDraft.value = JSON.parse(JSON.stringify({ event, group })) as EditorDraft
  editorOrigin.value = event
  editorIsNew.value = false
  editorOpen.value = true
}

const saveHook = (value: EditorDraft) => {
  if (editorOrigin.value && editorOrigin.value !== value.event) {
    const oldGroups = draft.value.hooks[editorOrigin.value] ?? []
    draft.value.hooks[editorOrigin.value] = oldGroups.filter((group) => group.id !== value.group.id)

    if (!draft.value.hooks[editorOrigin.value]!.length) {
      delete draft.value.hooks[editorOrigin.value]
    }
  }

  const groups = draft.value.hooks[value.event] ?? []
  const index = groups.findIndex((group) => group.id === value.group.id)

  if (index >= 0) {
    groups[index] = value.group
  } else {
    groups.push(value.group)
  }

  draft.value.hooks[value.event] = groups
}

const removeHook = (event: HookEvent, index: number) => {
  const groups = draft.value.hooks[event] ?? []
  groups.splice(index, 1)

  if (!groups.length) {
    delete draft.value.hooks[event]
  }
}

type WorkspaceRow = { path: string; label: string; trusted: boolean }

const workspaceRows = computed<WorkspaceRow[]>(() => {
  const trusted = new Set(hooks.value.trustedRoots)
  const rows = new Map<string, WorkspaceRow>()

  for (const container of chatContainers.value) {
    for (const root of container.roots) {
      rows.set(root.path, {
        path: root.path,
        label: container.name || root.path,
        trusted: trusted.has(root.path),
      })
    }
  }

  for (const root of trusted) {
    if (!rows.has(root)) {
      rows.set(root, { path: root, label: root, trusted: true })
    }
  }

  return [...rows.values()]
})

const setTrusted = async (path: string, value: unknown) => {
  if (typeof value !== 'boolean') {
    return
  }

  busy.value = true

  try {
    if (value) {
      await trustHookRoot(path)
    } else {
      await untrustHookRoot(path)
    }
  } finally {
    busy.value = false
  }
}

const toggleDisabled = async (value: unknown) => {
  if (typeof value === 'boolean') {
    await setSetting('hooksDisableAll', !value)
  }
}

const describeHandler = (handler: CommonHookHandler | DeepReadonly<CommonHookHandler>) => {
  if (handler.type === 'command') {
    return [handler.command, ...(handler.args ?? [])].join(' ')
  }

  if (handler.type === 'http') {
    return handler.url
  }

  if (handler.type === 'mcp_tool') {
    return `${handler.server}: ${handler.tool}`
  }

  return handler.prompt
}

const describeGroup = (group: HookMatcherGroup) => group.hooks.map(describeHandler).join(' · ')

const testCwd = computed(
  () => chatContainers.value.flatMap((container) => container.roots)[0]?.path ?? '',
)

const test = async (view: HookView | HookRow) => {
  busy.value = true

  try {
    await testHook(view.id, {
      hook_event_name: view.event,
      session_id: '',
      // An empty cwd would spawn the handler with no working directory at all
      cwd: testCwd.value,
      tool_name: view.matcher ?? '',
      prompt: '',
    })
  } finally {
    busy.value = false
  }
}

onMounted(() => {
  void refreshChatState()
  void refreshHooks().then(hydrate)
})
</script>

<template>
  <SettingsSection :title="t('settings.hooks.title')" :hint="t('settings.hooks.hint')">
    <template #actions>
      <PButton class="shrink-0" :loading="hooksLoading" @click="refreshHooks().then(hydrate)">
        {{ t('settings.hooks.refresh') }}
      </PButton>
      <PButton variant="primary" @click="addHook">{{ t('settings.hooks.form.addGroup') }}</PButton>
    </template>

    <div class="space-y-3">
      <SettingRow
        class="p-0!"
        :label="t('settings.hooks.disableAll.label')"
        :description="t('settings.hooks.disableAll.hint')"
      >
        <PToggle
          :model-value="!appSettings.hooksDisableAll"
          :aria-label="t('settings.hooks.disableAll.label')"
          @change="toggleDisabled"
        />
      </SettingRow>

      <PNote v-if="hooksError || localError" variant="error">{{ localError || hooksError }}</PNote>
      <PNote v-if="hookLastNotice" variant="warning">
        {{
          t('settings.hooks.notice', { kind: hookLastNotice.kind, message: hookLastNotice.message })
        }}
      </PNote>
      <PNote v-for="warning in hooks.warnings" :key="warning" variant="warning">{{
        warning
      }}</PNote>

      <PNote v-if="!userEntries.length">{{ t('settings.hooks.form.empty') }}</PNote>

      <div v-else class="divide-y rounded-lg border bg-background-100">
        <SettingRow
          v-for="entry in userEntries"
          :key="entry.group.id"
          :label="entry.event"
          :description="describeGroup(entry.group)"
        >
          <template #badge>
            <PBadge v-if="entry.group.matcher">{{ entry.group.matcher }}</PBadge>
          </template>
          <template #default>
            <PButton size="xs" variant="ghost" @click="editHook(entry.event, entry.group)">
              {{ t('settings.hooks.form.edit') }}
            </PButton>
            <PButton
              v-for="(handler, index) in entry.group.hooks"
              :key="index"
              size="xs"
              variant="ghost"
              :disabled="!isHookHandlerComplete(handler)"
              :title="t('settings.hooks.form.invalid')"
              @click="
                test({
                  id: entry.group.id,
                  source: 'user',
                  event: entry.event,
                  ...(entry.group.matcher ? { matcher: entry.group.matcher } : {}),
                  handler,
                })
              "
            >
              {{ t('settings.hooks.test') }}
            </PButton>
            <PButton
              size="xs"
              variant="ghost"
              class="text-red-900"
              :data-agent-confirm="t('settings.hooks.form.removeConfirm')"
              @click="removeHook(entry.event, entry.index)"
            >
              {{ t('settings.hooks.form.removeGroup') }}
            </PButton>
          </template>
        </SettingRow>
      </div>

      <div v-if="otherViews.length" class="rounded-lg border bg-background-100 p-3">
        <p class="mb-2 text-xs text-foreground-secondary">
          {{ t('settings.hooks.otherSources') }}
        </p>
        <div class="divide-y">
          <SettingRow
            v-for="view in otherViews"
            :key="`${view.id}:${view.handler.type}`"
            :label="view.event"
            :description="describeHandler(view.handler)"
          >
            <template #badge>
              <PBadge>{{ view.source }}</PBadge>
              <PBadge v-if="view.matcher">{{ view.matcher }}</PBadge>
            </template>
            <template #default>
              <PButton
                variant="ghost"
                :disabled="!isHookHandlerComplete(view.handler)"
                :title="t('settings.hooks.form.invalid')"
                @click="test(view)"
              >
                {{ t('settings.hooks.test') }}
              </PButton>
            </template>
          </SettingRow>
        </div>
      </div>

      <p class="text-xs text-foreground-secondary">{{ t('settings.hooks.trustHint') }}</p>
      <PNote v-if="!workspaceRows.length">{{ t('settings.hooks.noWorkspaces') }}</PNote>
      <div v-else class="divide-y rounded-lg border bg-background-100">
        <SettingRow
          v-for="workspace in workspaceRows"
          :key="workspace.path"
          :label="workspace.label"
          :description="workspace.path"
        >
          <template #badge>
            <PBadge v-if="!workspace.trusted" variant="gray-subtle">
              {{ t('settings.hooks.untrusted') }}
            </PBadge>
          </template>
          <template #default>
            <PToggle
              :model-value="workspace.trusted"
              :disabled="busy"
              :aria-label="`${t('settings.hooks.trust')} ${workspace.path}`"
              @change="setTrusted(workspace.path, $event)"
            />
          </template>
        </SettingRow>
      </div>

      <div class="rounded-lg border bg-background-100 p-3">
        <div class="mb-2 flex items-center justify-between">
          <p class="text-xs text-foreground-secondary">{{ t('settings.hooks.recordsTitle') }}</p>
          <PButton
            size="xs"
            variant="ghost"
            :disabled="!hooks.records.length"
            @click="clearHookRecords"
          >
            {{ t('settings.hooks.clearRecords') }}
          </PButton>
        </div>
        <PNote v-if="!hooks.records.length">{{ t('settings.hooks.recordsEmpty') }}</PNote>

        <div
          v-for="record in hooks.records.slice(0, 10)"
          :key="record.id"
          class="flex gap-1.5 text-xs not-last:mbe-1"
        >
          <span class="font-medium">{{ record.event }}</span>
          <span class="text-foreground-secondary">{{ record.source }}</span>
          <span class="text-foreground-secondary">{{ record.status }}</span>
          <span class="text-foreground-secondary">{{ record.durationMs }}ms</span>
          <span v-if="record.decision" class="text-foreground-secondary">{{
            record.decision
          }}</span>
        </div>

        <PNote v-if="hookLastRecord?.error" variant="error">{{ hookLastRecord.error }}</PNote>
      </div>
    </div>

    <HookEditorModal
      v-model="editorOpen"
      :value="editorDraft"
      :is-new="editorIsNew"
      @save="saveHook"
    />
  </SettingsSection>
</template>
