<script setup lang="ts">
import type {
  CommonHookHandler,
  HookConfig,
  HookEvent,
  HookMatcherGroup,
  HookView,
} from '../../../shared/hooks/types.js'
import type { ConnectionId } from '../../../shared/workspace/connections.js'
import { useMessage } from 'pxd/composables/use-message'
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { messageOf } from '../../../shared/core/guards.js'
import { isHookHandlerComplete } from '../../../shared/hooks/fields.js'
import { chatContainers, containerRootsOf, refreshChatState } from '../../composables/chat/state.js'
import { useLazyModal } from '../../composables/settings/use-lazy-modal.js'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import { useHooks } from '../../composables/use-hooks.js'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'

const HookEditorModal = defineAsyncComponent(() => import('./HookEditorModal.vue'))

const { t } = useI18n()
const {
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
} = useHooks()
const draft = ref<HookConfig>({ version: 1, hooks: {} })
const busy = shallowRef(false)
const { open: editorOpen, mounted: editorMounted } = useLazyModal()
const editorIsNew = shallowRef(false)
const editorOrigin = shallowRef<HookEvent | null>(null)
const editorDraft = shallowRef<{ event: HookEvent; group: HookMatcherGroup }>({
  event: 'PreToolUse',
  group: { id: '', source: 'user', hooks: [] },
})

type EditorDraft = { event: HookEvent; group: HookMatcherGroup }

let hydrating = false
let saveTimer: ReturnType<typeof setTimeout> | undefined
let lastSaved = ''
/** The draft moved while a save was in flight; it has to run once more when that one lands. */
let pendingSave = false

const configFromViews = (views: readonly HookView[]): HookConfig => {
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

  if (busy.value) {
    pendingSave = true
    return
  }

  busy.value = true

  try {
    await saveUserHooks(draft.value)
    lastSaved = json
    await refreshHooks()

    if (!pendingSave) {
      hydrate()
    }
  } catch (cause) {
    useMessage(messageOf(cause), { variant: 'error' })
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

type WorkspaceRow = {
  key: string
  connectionId: ConnectionId
  path: string
  label: string
  trusted: boolean
}

const rootKey = (connectionId: ConnectionId, path: string) => `${connectionId}\0${path}`

const workspaceRows = computed<WorkspaceRow[]>(() => {
  const trusted = new Set(
    hooks.value.trustedRoots.map((root) => rootKey(root.connectionId, root.path)),
  )
  const rows = new Map<string, WorkspaceRow>()

  for (const container of chatContainers.value) {
    for (const root of containerRootsOf(container.id)) {
      const key = rootKey(root.connectionId, root.path)

      rows.set(key, {
        key,
        connectionId: root.connectionId,
        path: root.path,
        label: container.name || root.path,
        trusted: trusted.has(key),
      })
    }
  }

  for (const root of hooks.value.trustedRoots) {
    const key = rootKey(root.connectionId, root.path)

    if (!rows.has(key)) {
      rows.set(key, {
        key,
        connectionId: root.connectionId,
        path: root.path,
        label: root.path,
        trusted: true,
      })
    }
  }

  return [...rows.values()]
})

const setTrusted = async (workspace: WorkspaceRow, value: unknown) => {
  if (typeof value !== 'boolean') {
    return
  }

  busy.value = true

  try {
    const root = { connectionId: workspace.connectionId, path: workspace.path }

    if (value) {
      await trustHookRoot(root)
    } else {
      await untrustHookRoot(root)
    }
  } finally {
    busy.value = false
  }
}

const toggleEnabled = async (value: unknown) => {
  if (typeof value === 'boolean') {
    await setSetting('hooksEnabled', value)
  }
}

const describeHandler = (handler: CommonHookHandler) => {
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
  () => chatContainers.value.flatMap((container) => containerRootsOf(container.id))[0]?.path ?? '',
)

const test = async (view: HookView) => {
  busy.value = true

  try {
    await testHook(view.id, view.handlerIndex, {
      hook_event_name: view.event,
      session_id: '',
      // An empty cwd would spawn the handler with no working directory at all
      cwd: view.cwd ?? testCwd.value,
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
      <div class="divide-y rounded-lg border bg-background-100">
        <SettingRow
          :label="t('settings.hooks.enabled.label')"
          :description="t('settings.hooks.enabled.hint')"
        >
          <PSwitch
            :model-value="appSettings.hooksEnabled"
            :aria-label="t('settings.hooks.enabled.label')"
            @change="toggleEnabled"
          />
        </SettingRow>
      </div>

      <PAlert v-if="hooksError" variant="error">{{ hooksError }}</PAlert>
      <PAlert v-if="hookLastNotice" variant="warning">
        {{
          t('settings.hooks.notice', { kind: hookLastNotice.kind, message: hookLastNotice.message })
        }}
      </PAlert>
      <PAlert v-for="warning in hooks.warnings" :key="warning" variant="warning">{{
        warning
      }}</PAlert>

      <div v-if="userEntries.length" class="divide-y rounded-lg border bg-background-100">
        <SettingRow
          v-for="entry in userEntries"
          :key="entry.group.id"
          :label="entry.event"
          :description="describeGroup(entry.group)"
        >
          <template #badge>
            <PTag v-if="entry.group.matcher">{{ entry.group.matcher }}</PTag>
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
                  handlerIndex: index,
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

      <PAlert v-else>{{ t('settings.hooks.form.empty') }}</PAlert>

      <div v-if="otherViews.length" class="rounded-lg border bg-background-100">
        <p class="border-b px-3 py-2 text-xs text-foreground-secondary">
          {{ t('settings.hooks.otherSources') }}
        </p>
        <div class="divide-y">
          <SettingRow
            v-for="view in otherViews"
            :key="`${view.id}:${view.handlerIndex}`"
            :label="view.event"
            :description="describeHandler(view.handler)"
          >
            <template #badge>
              <PTag>{{ view.source }}</PTag>
              <PTag v-if="view.matcher">{{ view.matcher }}</PTag>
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
      <div v-if="workspaceRows.length" class="divide-y rounded-lg border bg-background-100">
        <SettingRow
          v-for="workspace in workspaceRows"
          :key="workspace.key"
          :label="workspace.label"
          :description="workspace.path"
        >
          <template #badge>
            <PTag v-if="!workspace.trusted" variant="gray-subtle">
              {{ t('settings.hooks.untrusted') }}
            </PTag>
          </template>
          <template #default>
            <PSwitch
              :model-value="workspace.trusted"
              :disabled="busy"
              :aria-label="`${t('settings.hooks.trust')} ${workspace.label}`"
              @change="setTrusted(workspace, $event)"
            />
          </template>
        </SettingRow>
      </div>

      <PAlert v-else>{{ t('settings.hooks.noWorkspaces') }}</PAlert>

      <div v-if="hooks.records.length" class="rounded-lg border bg-background-100 p-3">
        <div class="mbe-2 flex items-center justify-between">
          <p class="text-xs text-foreground-secondary">{{ t('settings.hooks.recordsTitle') }}</p>
          <PPopconfirm
            :heading="t('settings.hooks.recordsClear')"
            :description="t('settings.hooks.recordsClearDescription')"
            :confirm-text="t('settings.hooks.recordsClear')"
            :cancel-text="t('settings.hooks.form.cancel')"
            confirm-variant="error"
            position="bottom-end"
            @confirm="clearHookRecords"
          >
            <PButton
              icon-only
              size="xs"
              variant="ghost"
              class="text-red-900"
              :title="t('settings.hooks.recordsClear')"
              :aria-label="t('settings.hooks.recordsClear')"
            >
              <ITablerTrash />
            </PButton>
          </PPopconfirm>
        </div>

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

        <PAlert v-if="hookLastRecord?.error" variant="error">{{ hookLastRecord.error }}</PAlert>
      </div>
      <PAlert v-else>{{ t('settings.hooks.recordsEmpty') }}</PAlert>
    </div>

    <HookEditorModal
      v-if="editorMounted"
      v-model="editorOpen"
      :value="editorDraft"
      :is-new="editorIsNew"
      @save="saveHook"
    />
  </SettingsSection>
</template>
