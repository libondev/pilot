<script setup lang="ts">
import type { GitUnstaged } from '../../../shared/git/changes.js'
import type { ActionContext } from '../../actions/types.js'
import { useMessage } from 'pxd/composables/use-message'
import { computed, onMounted, shallowRef } from 'vue'
import { errorText } from '../../i18n/errors.js'
import { electronApi } from '../../ipc/electron-api.js'

// The confirmation for the discard action: it reads its own preview, and the composer learns only
// the outcome it puts in `ctx.notice`.

const props = defineProps<{ ctx: ActionContext }>()

const emit = defineEmits<{
  done: []
}>()

const { t } = useI18n()
const showMessage = useMessage

const preview = shallowRef<GitUnstaged | null>(null)
const loading = shallowRef(false)
const discarding = shallowRef(false)
const loadFailure = shallowRef('')

const total = computed(() => preview.value?.files ?? 0)

const projects = computed(() =>
  (preview.value?.projects ?? []).filter((project) => project.files.length > 0),
)

const load = async () => {
  loading.value = true
  loadFailure.value = ''
  preview.value = null

  try {
    preview.value = (await electronApi?.git.unstaged(props.ctx.containerId)) ?? null
  } catch (cause) {
    loadFailure.value = errorText(cause)
  } finally {
    loading.value = false
  }
}

onMounted(load)

const apply = async () => {
  if (discarding.value || total.value === 0) {
    return
  }

  discarding.value = true

  try {
    const result = await electronApi?.git.discardUnstaged(props.ctx.containerId)

    if (result) {
      props.ctx.notice(
        result.failures.length
          ? {
              key: 'chat.discard.failed',
              named: { count: result.failures.length },
              count: result.failures.length,
              error: true,
            }
          : {
              key: 'chat.discard.done',
              named: { count: result.files },
              count: result.files,
            },
      )
      props.ctx.clearComposer()
      props.ctx.focus()
      emit('done')
    }
  } catch (cause) {
    showMessage(errorText(cause), { variant: 'error' })
  } finally {
    discarding.value = false
  }
}
</script>

<template>
  <PModal
    width="560px"
    :loading="loading"
    :model-value="true"
    :heading="t('chat.discard.title')"
    :subtitle="t('chat.discard.description')"
    @update:model-value="emit('done')"
  >
    <div class="flex flex-col gap-2">
      <PAlert v-if="loadFailure" variant="error" :text="loadFailure" />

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

              <span v-if="!file.binary" class="shrink-0">
                <span class="text-green-900">+{{ file.added }}</span>
                <span class="ms-1 text-red-900">−{{ file.removed }}</span>
              </span>
            </div>
          </div>
        </div>

        <p class="text-xs text-foreground-secondary">{{ t('chat.discard.kept') }}</p>
      </template>
    </div>

    <template #footer>
      <PButton :disabled="discarding" @click="emit('done')">
        {{ t('chat.discard.cancel') }}
      </PButton>

      <PButton
        v-if="total > 0"
        variant="error"
        :loading="discarding"
        :disabled="discarding"
        @click="apply"
      >
        {{ t('chat.discard.confirm', { count: total }, total) }}
      </PButton>
    </template>
  </PModal>
</template>
