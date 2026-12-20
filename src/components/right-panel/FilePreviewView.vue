<script setup lang="ts">
import type { FilePreview } from '../../../shared/files/file-preview.js'
import type { PanelTarget } from '../../composables/layout/use-right-panel.js'
import { formatByteSize } from '../../../shared/core/text.js'
import { appSettings } from '../../composables/use-app-settings.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi } from '../../ipc/electron-api.js'
import CodeEditor from '../editor/CodeEditor.vue'
import { languageOfPath } from '../editor/language-of.js'
import PanelToolbar from './PanelToolbar.vue'

const props = defineProps<{ target: PanelTarget }>()

const { t } = useI18n()

const path = computed(() => (props.target.kind === 'file' ? props.target.path : ''))

const internal = computed(() => props.target.kind === 'file' && props.target.internal === true)

const revealLine = computed(() => (props.target.kind === 'file' ? props.target.line : undefined))

const revealColumn = computed(() =>
  props.target.kind === 'file' ? props.target.column : undefined,
)

const content = shallowRef('')
const file = shallowRef<FilePreview>()
const failure = shallowRef('')
const loading = shallowRef(false)

const language = computed(() => languageOfPath(path.value))

const sizeText = computed(() => formatByteSize(file.value?.size ?? 0))

const load = async () => {
  loading.value = true
  failure.value = ''
  file.value = undefined
  content.value = ''

  try {
    const result = await electronApi?.files.read(path.value)

    if (!result) {
      failure.value = t('rightPanel.failure.unreadable')
    } else if (result.ok) {
      file.value = result.preview
      content.value = result.preview.text
    } else {
      failure.value = t(`rightPanel.failure.${result.reason}`)
    }
  } catch (cause) {
    failure.value = errorText(cause)
  } finally {
    loading.value = false
  }
}

watch(() => path.value, load, { immediate: true })
</script>

<template>
  <div class="size-full flex flex-col">
    <PanelToolbar
      :title="internal ? '' : path"
      :reveal-path="internal ? '' : path"
      :busy="loading"
      :wrap="!file?.pdfUrl"
      @refresh="load"
    />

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

          <div class="min-h-0 flex-1">
            <CodeEditor
              v-model="content"
              readonly
              :language="language"
              :wrap="appSettings.wrapPreview"
              :reveal-line="revealLine"
              :reveal-column="revealColumn"
            />
          </div>
        </template>
      </template>
    </div>
  </div>
</template>
