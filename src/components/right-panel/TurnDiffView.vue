<script setup lang="ts">
import type { PanelTarget } from '../../composables/layout/use-right-panel.js'
import { usePanesContext } from '../../contexts/panes.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi } from '../../ipc/electron-api.js'
import FileDiff from './FileDiff.vue'
import PanelToolbar from './PanelToolbar.vue'

// One file of one turn: the checkpoint's "before" against the file as it is now. The checkpoint keeps
// no "after", so a file touched again later is labelled instead of passed off as the turn's result.

const props = defineProps<{ target: PanelTarget }>()

const { t } = useI18n()
const { panel } = usePanesContext()

const path = computed(() => (props.target.kind === 'turn-diff' ? props.target.path : ''))
const seq = computed(() => (props.target.kind === 'turn-diff' ? props.target.seq : 0))
const sessionId = computed(() => (props.target.kind === 'turn-diff' ? props.target.sessionId : ''))
const base = computed(() => (props.target.kind === 'turn-diff' ? props.target.base : undefined))

const before = ref('')
const current = ref('')
const changedLater = ref(false)
const truncated = ref(false)
const binary = ref(false)
const exists = ref(false)
const failure = ref('')
const loading = ref(false)

const load = async () => {
  loading.value = true
  failure.value = ''
  binary.value = false
  truncated.value = false
  changedLater.value = false

  try {
    const [checkpoint, file] = await Promise.all([
      electronApi?.chat.turnBefore(sessionId.value, seq.value, path.value, base.value),
      electronApi?.files.read(path.value),
    ])

    // Retention drops old turns; there is no "before" to compare against any more
    if (!checkpoint) {
      failure.value = t('rightPanel.turnDiff.gone')

      return
    }

    before.value = checkpoint.before ?? ''
    changedLater.value = checkpoint.changedLater

    if (file?.ok) {
      exists.value = true
      current.value = file.preview.text
      truncated.value = file.preview.truncated
      binary.value = file.preview.binary

      return
    }

    // A deleted file has nothing to read: the whole text it had is the removal
    exists.value = false
    current.value = ''

    if (file && file.reason !== 'missing') {
      failure.value = t(`rightPanel.failure.${file.reason}`)
    }
  } catch (cause) {
    failure.value = errorText(cause)
  } finally {
    loading.value = false
  }
}

watch([path, seq, sessionId, base], () => void load(), { immediate: true })

const openFile = () => {
  panel.open({ kind: 'file', path: path.value })
}
</script>

<template>
  <div class="size-full flex flex-col">
    <PanelToolbar
      :title="path"
      :reveal-path="path"
      :openable="exists"
      :busy="loading"
      @open="openFile"
      @refresh="load"
    />

    <div class="min-h-0 flex-1 flex flex-col">
      <div v-if="loading" class="flex flex-1 items-center justify-center">
        <PSpinner />
      </div>

      <PAlert v-else-if="failure" variant="error" class="mx-2 mbs-2" :text="failure" />

      <template v-else>
        <PAlert
          v-if="changedLater"
          variant="warning"
          class="mx-2 mbs-2"
          :text="t('rightPanel.turnDiff.changedLater')"
        />

        <PAlert
          v-if="truncated"
          variant="warning"
          class="mx-2 mbs-2"
          :text="t('rightPanel.turnDiff.truncated')"
        />

        <PAlert
          v-else-if="binary"
          variant="warning"
          class="mx-2 mbs-2"
          :text="t('rightPanel.turnDiff.binary')"
        />

        <FileDiff
          v-else-if="before !== current"
          :key="`${sessionId}:${seq}:${path}`"
          :path="path"
          :original="before"
          :current="current"
          class="min-h-0 flex-1"
        />

        <div v-else class="flex-1 flex items-center justify-center p-4 text-center">
          <PText variant="secondary" class="text-xs">{{ t('rightPanel.turnDiff.noDiff') }}</PText>
        </div>
      </template>
    </div>
  </div>
</template>
