<script setup lang="ts">
import type { GitDiscardResult, GitUnstaged } from '../../../shared/git/changes.js'
import { computed, ref, watch } from 'vue'
import { errorText } from '../../i18n/errors.js'
import { electronApi } from '../../ipc/electron-api.js'

// The confirmation for `/discard`. What would go is the dialog's own subject, so it reads the
// preview itself and the composer only learns what happened.

const props = defineProps<{ open: boolean; containerId: string }>()

const emit = defineEmits<{
  close: []
  applied: [result: GitDiscardResult]
}>()

const { t } = useI18n()

const preview = ref<GitUnstaged | null>(null)
const loading = ref(false)
const discarding = ref(false)
const failure = ref('')

const total = computed(() => preview.value?.files ?? 0)

const projects = computed(() =>
  (preview.value?.projects ?? []).filter((project) => project.files.length > 0),
)

const load = async () => {
  loading.value = true
  failure.value = ''
  preview.value = null

  try {
    preview.value = (await electronApi?.git.unstaged(props.containerId)) ?? null
  } catch (cause) {
    failure.value = errorText(cause)
  } finally {
    loading.value = false
  }
}

watch(
  () => props.open,
  (open) => {
    if (open) {
      void load()
    }
  },
  { immediate: true },
)

const discard = async () => {
  if (discarding.value || total.value === 0) {
    return
  }

  discarding.value = true
  failure.value = ''

  try {
    const result = await electronApi?.git.discardUnstaged(props.containerId)

    if (result) {
      emit('applied', result)
    }
  } catch (cause) {
    failure.value = errorText(cause)
  } finally {
    discarding.value = false
  }
}
</script>

<template>
  <PModal
    width="560px"
    :loading="loading"
    :model-value="open"
    :title="t('chat.discard.title')"
    :subtitle="t('chat.discard.description')"
    @update:model-value="emit('close')"
  >
    <div class="flex flex-col gap-2">
      <PNote v-if="failure" variant="error" :text="failure" />

      <p v-else-if="total === 0" class="text-xs text-foreground-secondary">
        {{ t('chat.discard.none') }}
      </p>

      <template v-else>
        <p class="text-xs">
          {{ t('chat.discard.summary', { count: total }, total) }}
        </p>

        <div class="max-h-64 overflow-auto rounded-lg border bg-background-100">
          <div v-for="project in projects" :key="project.path">
            <div class="px-2 py-1 text-[11px] font-medium text-foreground-secondary">
              {{ project.label }}
            </div>

            <div
              v-for="file in project.files"
              :key="file.path"
              class="flex items-center gap-2 px-2 py-1 text-xs"
            >
              <span class="min-w-0 flex-1 truncate font-mono" :title="file.path">
                {{ file.path }}
              </span>

              <span v-if="!file.binary" class="shrink-0 tabular-nums">
                <span class="text-green-700">+{{ file.added }}</span>
                <span class="ms-1 text-red-700">−{{ file.removed }}</span>
              </span>
            </div>
          </div>
        </div>

        <p class="text-xs text-foreground-secondary">{{ t('chat.discard.kept') }}</p>
      </template>
    </div>

    <template #footer>
      <PButton :disabled="discarding" @click="emit('close')">
        {{ t('chat.discard.cancel') }}
      </PButton>

      <PButton
        v-if="total > 0"
        variant="error"
        :loading="discarding"
        :disabled="discarding"
        @click="discard"
      >
        {{ t('chat.discard.confirm', { count: total }, total) }}
      </PButton>
    </template>
  </PModal>
</template>
