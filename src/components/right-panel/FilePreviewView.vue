<script setup lang="ts">
import type { FilePreview } from '../../../shared/files/file-preview.js'
import type { PanelTarget } from '../../composables/layout/use-right-panel.js'
import type { LanguageName } from '../editor/languages.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi } from '../../ipc/electron-api.js'
import CodeEditor from '../editor/CodeEditor.vue'

const props = defineProps<{ target: PanelTarget }>()

const { t } = useI18n()

// An extension with no parser is previewed as plain text: line numbers and folding still work
const LANGUAGES: Record<string, LanguageName> = {
  bash: 'shell',
  cjs: 'javascript',
  css: 'css',
  diff: 'diff',
  htm: 'html',
  html: 'html',
  js: 'javascript',
  json: 'json',
  jsonc: 'json',
  jsx: 'jsx',
  less: 'css',
  markdown: 'markdown',
  md: 'markdown',
  mdx: 'markdown',
  mjs: 'javascript',
  patch: 'diff',
  scss: 'css',
  sh: 'shell',
  toml: 'toml',
  ts: 'typescript',
  tsx: 'tsx',
  vue: 'html',
  yaml: 'yaml',
  yml: 'yaml',
  zsh: 'shell',
}

const content = ref('')
const file = ref<FilePreview>()
const failure = ref('')
const loading = ref(false)

const language = computed(() => {
  const name = props.target.path.split(/[\\/]/).pop() ?? ''
  const dot = name.lastIndexOf('.')

  return dot < 0 ? undefined : LANGUAGES[name.slice(dot + 1).toLowerCase()]
})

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
    const result = await electronApi?.files.read(props.target.path)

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

watch(() => props.target.path, load, { immediate: true })
</script>

<template>
  <div class="size-full flex flex-col gap-2 ps-2">
    <div v-if="loading" class="flex flex-1 items-center justify-center">
      <PSpinner />
    </div>

    <PNote v-else-if="failure" variant="error" :text="failure" />

    <template v-else-if="file">
      <PNote v-if="file.binary" variant="warning" :text="t('rightPanel.binary')" />

      <template v-else>
        <PNote
          v-if="file.truncated"
          variant="warning"
          :text="t('rightPanel.truncated', { size: sizeText })"
        />

        <div class="min-h-0 flex-1">
          <CodeEditor v-model="content" readonly :language="language" />
        </div>
      </template>
    </template>
  </div>
</template>
