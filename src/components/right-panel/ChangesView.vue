<script setup lang="ts">
import type {
  GitChangeStatus,
  GitFileChange,
  GitFileText,
  GitProjectChanges,
  GitWorkspaceChanges,
} from '../../../shared/git/changes.js'
import type { PanelTarget } from '../../composables/layout/use-right-panel.js'
import PScrollArea from 'pxd/components/scroll-area'
import { computed, onMounted, shallowRef, watch } from 'vue'
import { fuzzyMatch } from '../../../shared/chat/fuzzy.js'
import { fileNameOf } from '../../../shared/core/file-name.js'
import { stripTrailingSeparators } from '../../../shared/core/path-text.js'
import { usePanesContext } from '../../contexts/panes.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi } from '../../ipc/electron-api.js'
import FileDiff from './FileDiff.vue'
import PanelToolbar from './PanelToolbar.vue'

const props = defineProps<{ target: PanelTarget }>()

const { t } = useI18n()
const { panel } = usePanesContext()

const containerId = computed(() =>
  props.target.kind === 'changes' ? props.target.containerId : '',
)

interface ChangesNode {
  value: string
  label: string
  project?: GitProjectChanges
  file?: GitFileChange
}

const statusMark: Record<GitChangeStatus, string> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
}

const statusClass: Record<GitChangeStatus, string> = {
  added: 'text-green-700',
  modified: 'text-amber-700',
  deleted: 'text-red-700',
  renamed: 'text-blue-700',
}

const changes = shallowRef<GitWorkspaceChanges>({ projects: [], truncated: false })
const loading = shallowRef(false)
const failure = shallowRef('')

const selectedKey = shallowRef('')
const expandedKeys = shallowRef<string[]>([])
const query = shallowRef('')
const treeArea = shallowRef<InstanceType<typeof PScrollArea>>()

const text = shallowRef<Extract<GitFileText, { ok: true }> | null>(null)
const textFailure = shallowRef('')
const textLoading = shallowRef(false)
const textRevision = shallowRef(0)

let textToken = 0

const projectValue = (path: string) => `p:${path}`
const fileValue = (project: string, path: string) => `f:${project}\u0000${path}`

const nodeOf = (node: unknown) => node as ChangesNode

const nodeMatches = (node: { label?: unknown }, query: string) =>
  fuzzyMatch(String(node.label ?? ''), query) !== null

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

// Unmerged wins over the letter: it says why the file looks the way it does below
const markOf = (file?: GitFileChange) => {
  if (!file) {
    return ''
  }

  return file.conflict ? 'U' : statusMark[file.status]
}

const markClass = (file?: GitFileChange) => {
  if (!file) {
    return ''
  }

  return file.conflict ? 'text-purple-700' : statusClass[file.status]
}

const titleOf = (file?: GitFileChange) => {
  if (!file) {
    return ''
  }

  return file.from ? `${file.from} → ${file.path}` : file.path
}

const nodeText = (node: ChangesNode) =>
  node.file ? fileNameOf(node.label) : `${node.label}(${node.project?.files.length ?? 0})`

/** The project root spelled with one separator, so the panel's file tab can open the path. */
const absoluteOf = (project: GitProjectChanges, path: string) =>
  `${stripTrailingSeparators(project.path)}/${path}`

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
    const result = await electronApi?.git.file(current.project.path, {
      path: current.file.path,
      from: current.file.from,
      status: current.file.status,
    })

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

const onExpanded = (keys: readonly unknown[]) => {
  expandedKeys.value = keys.map((key) => String(key))
}

const openFile = () => {
  const current = selected.value

  if (!current || current.file.status === 'deleted') {
    return
  }

  panel.open({ kind: 'file', path: absoluteOf(current.project, current.file.path) })
}

watch(() => props.target, load)
watch(() => selectedKey.value, loadText)

// A file that left the worktree — or was restored by a rollback — has no row to stay selected on
watch(
  () => tree.value,
  () => {
    if (selectedKey.value.startsWith('f:') && !selected.value) {
      selectedKey.value = ''
    }
  },
)

onMounted(() => void load())
</script>

<template>
  <div class="changes-view size-full flex flex-col">
    <PanelToolbar
      :title="selected ? titleOf(selected.file) : ''"
      :reveal-path="selected ? absoluteOf(selected.project, selected.file.path) : ''"
      :openable="selected ? selected.file.status !== 'deleted' : undefined"
      :busy="loading"
      @open="openFile"
      @refresh="load()"
    />

    <div class="changes-view-split flex-1 min-h-0">
      <div class="changes-view-list min-h-0 flex flex-col">
        <div class="shrink-0 px-1 pt-1 pb-1">
          <PInputSearch
            v-model="query"
            clearable
            :placeholder="t('rightPanel.changes.search')"
            :aria-label="t('rightPanel.changes.search')"
            :loading="loading"
          />
        </div>

        <PScrollArea
          ref="treeArea"
          class="flex-1 min-h-0"
          content-class="px-1 pb-1"
          fader-direction="vertical"
        >
          <PTree
            :expanded-keys="expandedKeys"
            :data="tree"
            :model-value="selectedKey"
            virtual
            :scroll-target="treeArea?.contentEl ?? null"
            :search-value="query"
            :indent="0"
            :show-switcher="false"
            :show-checkbox="false"
            expand-only
            :filter-method="nodeMatches"
            @update:expanded-keys="onExpanded"
            @update:model-value="onSelect"
          >
            <template #node-icon="{ node, expanded }">
              <span
                v-if="nodeOf(node).file"
                class="w-3 shrink-0 text-center text-xs font-semibold"
                :class="markClass(nodeOf(node).file)"
              >
                {{ markOf(nodeOf(node).file) }}
              </span>
              <template v-else>
                <ITablerFolderOpen
                  v-if="expanded"
                  class="size-3.5 shrink-0 text-foreground-secondary mbs-0.5"
                />
                <ITablerFolder class="size-3.5 shrink-0 text-foreground-secondary mbs-0.5" v-else />
              </template>
            </template>

            <template #node-content="{ node }">
              {{ nodeText(nodeOf(node)) }}
            </template>

            <template #node-suffix="{ node }">
              <span v-if="nodeOf(node).file" class="text-xs text-foreground-secondary">
                <span class="text-green-900">+{{ nodeOf(node).file?.added }}</span>
                <span class="ms-1 text-red-900">−{{ nodeOf(node).file?.removed }}</span>
              </span>
              <span
                v-else-if="stateText(nodeOf(node).project)"
                class="text-xs text-foreground-secondary"
              >
                {{ stateText(nodeOf(node).project) }}
              </span>
            </template>

            <template #empty>
              <div class="flex items-center justify-center p-2">
                <PSpinner v-if="loading" />
                <span v-else class="text-xs text-foreground-secondary">
                  {{ t('rightPanel.changes.empty') }}
                </span>
              </div>
            </template>
          </PTree>
        </PScrollArea>
      </div>

      <div class="changes-view-detail min-h-0 min-w-0 flex flex-1 flex-col">
        <PAlert v-if="failure" variant="error" class="m-2" :text="failure" />

        <div v-else-if="textLoading" class="flex-1 flex items-center justify-center">
          <PSpinner />
        </div>

        <PAlert v-else-if="textFailure" variant="error" class="m-2" :text="textFailure" />

        <PAlert
          v-else-if="text?.binary"
          variant="warning"
          class="m-2"
          :text="t('rightPanel.changes.binary')"
        />

        <template v-else-if="text">
          <PAlert
            v-if="selected?.file.conflict"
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
            <PText variant="secondary" class="text-xs">{{ t('rightPanel.changes.noDiff') }}</PText>
          </div>
        </template>

        <div v-else class="flex-1 flex items-center justify-center p-4 text-center">
          <PText variant="secondary" class="text-xs">{{ t('rightPanel.changes.pick') }}</PText>
        </div>
      </div>
    </div>

    <PAlert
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

.changes-view-list {
  width: 13rem;
  flex-shrink: 0;
  border-right-width: 1px;
  border-bottom-width: 0;
  background-color: var(--color-background-200);
}

.changes-view .pxd-tree--content {
  font-size: 0.8125rem;
}

@container (max-width: 560px) {
  .changes-view-split {
    flex-direction: column;
  }

  .changes-view-list {
    width: 100%;
    height: 40%;
    flex-shrink: 1;
    border-right-width: 0;
    border-bottom-width: 1px;
  }
}
</style>
