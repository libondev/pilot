<script setup lang="ts">
import type { FilePreview } from '../../../shared/files/file-preview.js'
import type { PanelTarget } from '../../composables/layout/use-right-panel.js'
import { useMessage } from 'pxd/composables/use-message'
import ITablerCode from '~icons/tabler/code'
import ITablerEye from '~icons/tabler/eye'
import { formatByteSize } from '../../../shared/core/text.js'
import { useCurrentChatSession } from '../../composables/chat/session.js'
import { sessionById } from '../../composables/chat/state.js'
import { appSettings } from '../../composables/use-app-settings.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi } from '../../ipc/electron-api.js'
import CodeEditor from '../editor/CodeEditor.vue'
import { languageOfPath } from '../editor/language-of.js'
import PanelToolbar from './PanelToolbar.vue'

const props = defineProps<{ target: PanelTarget }>()

const { t } = useI18n()
const showMessage = useMessage

const path = computed(() => (props.target.kind === 'file' ? props.target.path : ''))

const connectionId = computed(() =>
  props.target.kind === 'file' ? props.target.connectionId : undefined,
)

const internal = computed(() => props.target.kind === 'file' && props.target.internal === true)

const revealLine = computed(() => (props.target.kind === 'file' ? props.target.line : undefined))

const revealColumn = computed(() =>
  props.target.kind === 'file' ? props.target.column : undefined,
)

const content = shallowRef('')
const file = shallowRef<FilePreview>()
const failure = shallowRef('')
const loading = shallowRef(false)
const htmlMode = shallowRef<'preview' | 'source'>('preview')
const previewVersion = shallowRef(0)

const language = computed(() => languageOfPath(path.value))
const isHtmlFile = computed(() => /\.(?:html|htm)$/i.test(path.value))
const canPreviewHtml = computed(() =>
  Boolean(file.value && !file.value.binary && !file.value.pdfUrl && isHtmlFile.value),
)
const showingHtmlPreview = computed(() => canPreviewHtml.value && htmlMode.value === 'preview')

const previewEnabled = computed({
  get: () => htmlMode.value === 'preview',
  set: (enabled: boolean) => {
    htmlMode.value = enabled ? 'preview' : 'source'
  },
})

const previewToggleLabel = computed(() =>
  previewEnabled.value ? t('rightPanel.viewSource') : t('rightPanel.previewHtml'),
)

const sizeText = computed(() => formatByteSize(file.value?.size ?? 0))

const currentChat = useCurrentChatSession()
const activeChat = computed(() => currentChat.value?.chat.value)
const archived = computed(() => {
  const id = activeChat.value?.session.id

  return Boolean(id && sessionById.value.get(id)?.archived)
})
const canAddToChat = computed(() =>
  Boolean(
    file.value &&
    !internal.value &&
    activeChat.value &&
    !archived.value &&
    !currentChat.value?.loading.value,
  ),
)
const adding = shallowRef(false)

const addToChat = async () => {
  const chat = currentChat.value

  if (!chat || !canAddToChat.value || adding.value) {
    return
  }

  adding.value = true

  try {
    const added = await chat.addMentions([path.value], connectionId.value)

    if (!added) {
      showMessage(t('rightPanel.mentionFailed'), { variant: 'error' })
    }
  } finally {
    adding.value = false
  }
}

const load = async () => {
  loading.value = true
  failure.value = ''
  file.value = undefined
  content.value = ''

  try {
    const result = await electronApi?.files.read(path.value, connectionId.value)

    if (!result) {
      failure.value = t('rightPanel.failure.unreadable')
    } else if (result.ok) {
      file.value = result.preview
      content.value = result.preview.text
      previewVersion.value += 1
    } else {
      failure.value = t(`rightPanel.failure.${result.reason}`)
    }
  } catch (cause) {
    failure.value = errorText(cause)
  } finally {
    loading.value = false
  }
}

watch(
  [path, connectionId],
  () => {
    htmlMode.value = revealLine.value === undefined ? 'preview' : 'source'
    void load()
  },
  { immediate: true },
)

watch(revealLine, (line) => {
  if (line !== undefined) {
    htmlMode.value = 'source'
  }
})

const highlightedLines = shallowRef<number[] | undefined>()
let highlightTimer: ReturnType<typeof setTimeout> | undefined

const clearHighlight = () => {
  clearTimeout(highlightTimer)
  highlightTimer = undefined
  highlightedLines.value = undefined
}

// The row marks where the jump landed; it stays briefly so a past jump does not read as current.
watch(
  [revealLine, () => props.target],
  () => {
    clearHighlight()

    if (revealLine.value === undefined) {
      return
    }

    highlightedLines.value = [revealLine.value]
    highlightTimer = setTimeout(() => {
      highlightTimer = undefined
      highlightedLines.value = undefined
    }, 2000)
  },
  { immediate: true },
)

onBeforeUnmount(clearHighlight)
</script>

<template>
  <div class="size-full flex flex-col">
    <PanelToolbar
      :title="internal ? '' : path"
      :reveal-path="internal ? '' : path"
      :reveal-connection-id="internal ? undefined : connectionId"
      :busy="loading"
      :wrap="!file?.pdfUrl && !showingHtmlPreview"
      :mentionable="canAddToChat"
      :mention-busy="adding"
      @mention="addToChat"
      @refresh="load"
    >
      <template #actions>
        <PToggleButton
          v-if="canPreviewHtml"
          v-model="previewEnabled"
          icon-only
          size="xxs"
          variant="ghost"
          data-press-ok
          :aria-pressed="previewEnabled"
          :aria-label="previewToggleLabel"
          :title="previewToggleLabel"
        >
          <ITablerEye v-if="previewEnabled" />
          <ITablerCode v-else />
        </PToggleButton>
      </template>
    </PanelToolbar>

    <div class="min-h-0 flex-1 flex flex-col">
      <div v-if="loading" class="flex flex-1 items-center justify-center">
        <PSpinner />
      </div>

      <PAlert v-else-if="failure" variant="error" :text="failure" class="mx-2 mbs-2" />

      <template v-else-if="file">
        <iframe
          v-if="file.pdfUrl"
          :key="file.pdfUrl"
          :src="file.pdfUrl"
          :title="file.name"
          class="size-full border-0"
        />

        <PAlert
          v-else-if="file.binary"
          variant="warning"
          class="mx-2 mbs-2"
          :text="t('rightPanel.binary')"
        />

        <template v-else>
          <PAlert
            v-if="file.truncated"
            variant="warning"
            class="mx-2 mbs-2"
            :text="t('rightPanel.truncated', { size: sizeText })"
          />

          <iframe
            v-if="showingHtmlPreview"
            :key="`${path}:${connectionId ?? ''}:${previewVersion}`"
            :srcdoc="content"
            :title="file.name"
            sandbox="allow-scripts"
            referrerpolicy="no-referrer"
            class="min-h-0 flex-1 size-full border-0 bg-white"
          />

          <div v-else class="min-h-0 flex-1">
            <CodeEditor
              v-model="content"
              readonly
              :language="language"
              :wrap="appSettings.wrapPreview"
              :reveal-line="revealLine"
              :reveal-column="revealColumn"
              :highlighted-lines="highlightedLines"
            />
          </div>
        </template>
      </template>
    </div>
  </div>
</template>
