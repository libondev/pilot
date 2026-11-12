<script setup lang="ts">
import type {
  GitChangeStatus,
  GitFileChange,
  GitFileText,
  GitProjectChanges,
  GitWorkspaceChanges,
} from '../../../shared/git/changes.js'
import type { PanelTarget } from '../../composables/layout/use-right-panel.js'
import { computed, onMounted, ref, watch } from 'vue'
import { errorText } from '../../i18n/errors.js'
import { electronApi } from '../../ipc/electron-api.js'
import FileDiff from './FileDiff.vue'

const props = defineProps<{ target: PanelTarget }>()

const { t } = useI18n()

// The panel dispatches on the kind it already carries; this is the one view that lists a container
const containerId = computed(() =>
  props.target.kind === 'changes' ? props.target.containerId : '',
)

interface ChangesNode {
  value: string
  label: string
  project?: GitProjectChanges
  file?: GitFileChange
}

const statusMark: Record<GitChangeStatus, string> = { added: 'A', modified: 'M', deleted: 'D' }

const statusClass: Record<GitChangeStatus, string> = {
  added: 'text-green-700',
  modified: 'text-amber-700',
  deleted: 'text-red-700',
}

const changes = ref<GitWorkspaceChanges>({ projects: [], truncated: false })
const loading = ref(false)
const failure = ref('')

const selectedKey = ref('')
const expandedKeys = ref<string[]>([])

const text = ref<Extract<GitFileText, { ok: true }> | null>(null)
const textFailure = ref('')
const textLoading = ref(false)
const textRevision = ref(0)

let textToken = 0

const projectValue = (path: string) => `p:${path}`
const fileValue = (project: string, path: string) => `f:${project}\u0000${path}`

const baseName = (path: string) => path.split('/').pop() ?? path

const nodeOf = (node: unknown) => node as ChangesNode

const tree = computed<ChangesNode[]>(() =>
  changes.value.projects.map((project) => ({
    value: projectValue(project.path),
    label: project.label,
    project,
    children: project.files.map((file) => ({
      value: fileValue(project.path, file.path),
      label: file.path,
      project,
      file,
    })),
  })),
)

const total = computed(() =>
  changes.value.projects.reduce((sum, project) => sum + project.files.length, 0),
)

const summary = computed(() => t('rightPanel.changes.summary', { count: total.value }, total.value))

const selected = computed(() => {
  const key = selectedKey.value

  if (!key.startsWith('f:')) {
    return null
  }

  const [projectPath, path] = key.slice(2).split('\u0000')
  const project = changes.value.projects.find((entry) => entry.path === projectPath)
  const file = project?.files.find((entry) => entry.path === path)

  return project && file ? { project, file } : null
})

const markOf = (file?: GitFileChange) => (file ? statusMark[file.status] : '')
const markClass = (file?: GitFileChange) => (file ? statusClass[file.status] : '')

const stateText = (project?: GitProjectChanges) =>
  project && project.state !== 'ok' ? t(`rightPanel.changes.state.${project.state}`) : ''

const loadText = async () => {
  const current = selected.value
  const token = ++textToken

  text.value = null
  textFailure.value = ''
  textLoading.value = Boolean(current)

  if (!current) {
    return
  }

  try {
    const result = await electronApi?.git.file(current.project.path, current.file.path)

    if (token !== textToken) {
      return
    }

    if (!result) {
      textFailure.value = t('rightPanel.changes.failure.unreadable')
    } else if (result.ok) {
      text.value = result
      // The editor reads `original` once, so a new version of the same file remounts through this
      textRevision.value += 1
    } else {
      textFailure.value = t(`rightPanel.changes.failure.${result.reason}`)
    }
  } catch (cause) {
    if (token === textToken) {
      textFailure.value = errorText(cause)
    }
  } finally {
    if (token === textToken) {
      textLoading.value = false
    }
  }
}

const load = async () => {
  if (loading.value) {
    return
  }

  loading.value = true
  failure.value = ''

  try {
    const next = await electronApi?.git.changes(containerId.value)

    if (!next) {
      return
    }

    const first = !changes.value.projects.length

    changes.value = next

    if (first) {
      expandedKeys.value = next.projects.map((project) => projectValue(project.path))
    }

    // This call is the only thing that refreshes the list, so the text on screen has to follow it
    if (selected.value) {
      void loadText()
    }
  } catch (cause) {
    failure.value = errorText(cause)
  } finally {
    loading.value = false
  }
}

const onSelect = (value: unknown) => {
  if (typeof value === 'string' && value.startsWith('f:')) {
    selectedKey.value = value
  }
}

watch(selectedKey, loadText)

// Opening the view again replaces its target, even when the tab is the one already open: that is
// the click that asks for a fresh list, so a new target is what reloads it.
watch(() => props.target, load)

// A file that left the worktree — or was restored by a rollback — has no row to stay selected on
watch(tree, () => {
  if (selectedKey.value.startsWith('f:') && !selected.value) {
    selectedKey.value = ''
  }
})

onMounted(() => void load())
</script>

<template>
  <div class="changes-view size-full flex flex-col">
    <div class="shrink-0 flex items-center gap-2 border-b px-2 py-1">
      <span class="min-w-0 flex-1 truncate text-xs text-foreground-secondary">{{ summary }}</span>

      <PButton
        icon
        size="xxs"
        variant="ghost"
        :disabled="loading"
        :title="t('rightPanel.changes.refresh')"
        :aria-label="t('rightPanel.changes.refresh')"
        @click="load()"
      >
        <ITablerRefresh class="text-gray-900" />
      </PButton>
    </div>

    <div class="changes-view-split flex-1 min-h-0">
      <div class="changes-view-list min-h-0 border-r">
        <PScrollable class="size-full" content-class="p-1" fader-direction="vertical">
          <PTree
            v-model:expanded-keys="expandedKeys"
            :data="tree"
            :model-value="selectedKey"
            :indent="24"
            :show-switcher="false"
            :show-checkbox="false"
            expand-only
            @update:model-value="onSelect"
          >
            <template #node-icon="{ node }">
              <span
                v-if="nodeOf(node).file"
                class="w-3 shrink-0 text-center text-xs font-semibold"
                :class="markClass(nodeOf(node).file)"
              >
                {{ markOf(nodeOf(node).file) }}
              </span>
              <ITablerFolder v-else class="size-3.5 shrink-0 text-foreground-secondary" />
            </template>

            <template #node-content="{ node }">
              <PScrollText
                class="text-xs"
                :text="nodeOf(node).file ? baseName(nodeOf(node).label) : nodeOf(node).label"
                :title="nodeOf(node).label"
              />
            </template>

            <template #node-suffix="{ node }">
              <span
                v-if="nodeOf(node).file"
                class="text-[11px] tabular-nums text-foreground-secondary"
              >
                <span class="text-green-700">+{{ nodeOf(node).file?.added }}</span>
                <span class="ms-1 text-red-700">−{{ nodeOf(node).file?.removed }}</span>
              </span>
              <span
                v-else-if="stateText(nodeOf(node).project)"
                class="text-[11px] text-foreground-secondary"
              >
                {{ stateText(nodeOf(node).project) }}
              </span>
            </template>

            <template #empty>{{ t('rightPanel.changes.empty') }}</template>
          </PTree>
        </PScrollable>
      </div>

      <div class="changes-view-detail min-h-0 min-w-0 flex flex-1 flex-col">
        <PNote v-if="failure" variant="error" class="m-2" :text="failure" />

        <div v-else-if="textLoading" class="flex-1 flex items-center justify-center">
          <PSpinner />
        </div>

        <PNote v-else-if="textFailure" variant="error" class="m-2" :text="textFailure" />

        <PNote
          v-else-if="text?.binary"
          variant="warning"
          class="m-2"
          :text="t('rightPanel.changes.binary')"
        />

        <template v-else-if="text">
          <PNote
            v-if="text.conflict"
            variant="warning"
            class="m-2"
            :text="t('rightPanel.changes.conflict')"
          />

          <FileDiff
            v-if="text.original !== text.current"
            :key="textRevision"
            :path="selected?.file.path ?? ''"
            :original="text.original"
            :current="text.current"
            class="min-h-0 flex-1"
          />

          <div v-else class="flex-1 flex items-center justify-center p-4 text-center">
            <PText secondary class="text-xs">{{ t('rightPanel.changes.noDiff') }}</PText>
          </div>
        </template>

        <div v-else class="flex-1 flex items-center justify-center p-4 text-center">
          <PText secondary class="text-xs">{{ t('rightPanel.changes.pick') }}</PText>
        </div>
      </div>
    </div>

    <PNote
      v-if="changes.truncated"
      variant="warning"
      class="m-2"
      :text="t('rightPanel.changes.truncated', { count: total })"
    />
  </div>
</template>

<style>
.changes-view {
  container-type: inline-size;
}

.changes-view-split {
  display: flex;
}

/* The list keeps its own ground: a border would have to flip with the direction below */
.changes-view-list {
  width: 13rem;
  flex-shrink: 0;
  background-color: var(--color-background-200);
}

/* Narrower than this the two columns cannot both show anything usable, so they stack instead */
@container (max-width: 560px) {
  .changes-view-split {
    flex-direction: column;
  }

  .changes-view-list {
    width: 100%;
    height: 40%;
    flex-shrink: 1;
  }
}
</style>
