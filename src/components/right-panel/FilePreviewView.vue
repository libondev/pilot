<script setup lang="ts">
import type { FilePreview } from '../../../shared/files/file-preview.js'
import type { PanelTarget } from '../../composables/layout/use-right-panel.js'
import { appSettings } from '../../composables/use-app-settings.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi } from '../../ipc/electron-api.js'
import CodeEditor from '../editor/CodeEditor.vue'
import { languageOfPath } from '../editor/language-of.js'
import PanelToolbar from './PanelToolbar.vue'

const props = defineProps<{ target: PanelTarget }>()

const { t } = useI18n()

// The panel dispatches on the kind it already carries; this is the one view that reads a path
const path = computed(() => (props.target.kind === 'file' ? props.target.path : ''))

const content = ref('')
const file = ref<FilePreview>()
const failure = ref('')
const loading = ref(false)

const language = computed(() => languageOfPath(path.value))

const sizeText = computed(() => {
  const size = file.value?.size ?? 0

  return size >= 1024 * 1024
    ? `${(size / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(size / 1024))} KB`
})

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
    <PanelToolbar :title="path" :busy="loading" @refresh="load" />

    <div class="min-h-0 flex-1 flex flex-col gap-2">
      <div v-if="loading" class="flex flex-1 items-center justify-center">
        <PSpinner />
      </div>

      <PNote v-else-if="failure" variant="error" :text="failure" class="m-2" />

      <template v-else-if="file">
        <PNote v-if="file.binary" variant="warning" :text="t('rightPanel.binary')" />

        <template v-else>
          <PNote
            v-if="file.truncated"
            variant="warning"
            :text="t('rightPanel.truncated', { size: sizeText })"
          />

          <div class="min-h-0 flex-1">
            <CodeEditor
              v-model="content"
              readonly
              :language="language"
              :wrap="appSettings.wrapPreview"
            />
          </div>
        </template>
      </template>
    </div>
  </div>
</template>
