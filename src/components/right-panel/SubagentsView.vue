<script setup lang="ts">
import type { ChatSubagentSummary } from '../../../shared/chat/chat.js'
import type { SubagentStatus } from '../../../shared/chat/subagent-status.js'
import type { PanelTarget } from '../../composables/layout/use-right-panel.js'
import { useMessage } from 'pxd/composables/use-message'
import { computed, shallowRef, watch } from 'vue'
import ITablerPlayerPlay from '~icons/tabler/player-play'
import ITablerPlayerStopFilled from '~icons/tabler/player-stop-filled'
import ITablerSend from '~icons/tabler/send'
import { subagentStatusOf } from '../../../shared/chat/subagent-status.js'
import { useSubagents } from '../../composables/chat/use-subagents.js'
import { usePanesContext } from '../../contexts/panes.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi } from '../../ipc/electron-api.js'
import PanelToolbar from './PanelToolbar.vue'
import SubagentView from './SubagentView.vue'

const props = defineProps<{ target: PanelTarget }>()

const { t } = useI18n()
const { panel } = usePanesContext()

const parentId = computed(() => (props.target.kind === 'subagents' ? props.target.sessionId : ''))
const selectedId = computed(() =>
  props.target.kind === 'subagents' ? props.target.childId : undefined,
)
const selectedTitle = computed(() =>
  props.target.kind === 'subagents' ? props.target.title : undefined,
)
const { items } = useSubagents(() => parentId.value)

const statusClass = {
  running: 'text-green-900',
  waiting: 'text-amber-900',
  error: 'text-red-900',
  interrupted: 'text-amber-900',
  done: 'text-foreground-secondary',
} as const satisfies Record<SubagentStatus, string>

const multiple = computed(() => items.value.length > 1)
const selectedItem = computed(() => items.value.find((item) => item.id === selectedId.value))
const options = computed(() =>
  items.value.map((item) => {
    const status = subagentStatusOf(item)

    return {
      label: item.title,
      value: item.id,
      statusText: t(`chat.subagents.status.${status}`),
      statusClass: statusClass[status],
      kind: item.kind,
    }
  }),
)

const summaryOf = (value: unknown) => items.value.find((item) => item.id === value)

const select = (item: ChatSubagentSummary) => {
  if (item.id === selectedId.value) {
    return
  }

  panel.open({
    kind: 'subagents',
    sessionId: parentId.value,
    childId: item.id,
    title: item.title,
  })
}

const onPick = (value: unknown) => {
  const item = summaryOf(value)

  if (item) {
    select(item)
  }
}

// Without a requested child, show the one that needs attention first; a tab title names the selected one.
watch(
  [items, selectedId, selectedTitle, parentId],
  ([list, id, title, parent]) => {
    if (!parent || !list.length) {
      return
    }

    if (id) {
      const item = list.find((entry) => entry.id === id)

      if (item && item.title !== title) {
        panel.open({ kind: 'subagents', sessionId: parent, childId: id, title: item.title })
      }

      return
    }

    const next = list.find((item) => item.running || item.waiting) ?? list[0]

    if (next) {
      panel.open({ kind: 'subagents', sessionId: parent, childId: next.id, title: next.title })
    }
  },
  { immediate: true },
)

const stop = (item: ChatSubagentSummary) => {
  void electronApi?.chat.abort(item.id, 'now')
}

const stopSelected = () => {
  if (selectedItem.value) {
    stop(selectedItem.value)
  }
}

const draft = shallowRef('')
const busy = shallowRef(false)
const canContinue = shallowRef(false)
const streaming = computed(() => {
  const id = selectedId.value

  return id ? items.value.some((item) => item.id === id && item.running) : false
})

watch(selectedId, () => {
  draft.value = ''
  busy.value = false
  canContinue.value = false
})

const send = async (mode: 'send' | 'steer' | 'queue') => {
  const id = selectedId.value
  const text = draft.value.trim()

  if (!id || !text || busy.value) {
    return
  }

  busy.value = true

  try {
    if (mode === 'steer') {
      await electronApi?.chat.steer(id, text, [])
    } else if (mode === 'queue') {
      await electronApi?.chat.enqueue(id, text, [])
    } else {
      await electronApi?.chat.send(id, text, [])
    }

    draft.value = ''
  } catch (cause) {
    useMessage(errorText(cause), { variant: 'error' })
  } finally {
    busy.value = false
  }
}

const continueRun = async () => {
  const id = selectedId.value

  if (!id || busy.value) {
    return
  }

  busy.value = true

  try {
    await electronApi?.chat.continueReply(id)
  } catch (cause) {
    useMessage(errorText(cause), { variant: 'error' })
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <PanelToolbar :title="t('rightPanel.view.subagents')" />

    <div
      v-if="!items.length"
      class="flex flex-1 items-center justify-center p-4 text-sm text-foreground-secondary"
    >
      {{ t('rightPanel.subagents.empty') }}
    </div>

    <template v-else>
      <div v-if="multiple" class="flex shrink-0 items-center gap-1 border-b p-1.5">
        <div class="min-w-0 flex-1">
          <PSelect
            variant="ghost"
            position="bottom-start"
            :model-value="selectedId ?? ''"
            :options="options"
            :placeholder="t('rightPanel.view.subagents')"
            @update:model-value="onPick"
          >
            <template #item="{ item }">
              <span
                class="min-w-0 flex-1 truncate"
                :title="typeof item.label === 'string' ? item.label : undefined"
              >
                {{ item.label }}
              </span>
              <span class="shrink-0 text-xs" :class="item.statusClass">
                {{ item.statusText }}
              </span>
              <span class="shrink-0 text-xs text-foreground-secondary">
                {{ item.kind }}
              </span>
            </template>
          </PSelect>
        </div>

        <PButton
          v-if="selectedItem?.running"
          icon-only
          variant="ghost"
          class="text-red-900 bg-red-200"
          :title="t('chat.subagents.stop')"
          :aria-label="t('chat.subagents.stop')"
          @click="stopSelected"
        >
          <ITablerPlayerStopFilled />
        </PButton>
      </div>

      <template v-if="selectedId">
        <SubagentView
          :session-id="selectedId"
          :parent-session-id="parentId"
          class="min-h-0 flex-1"
          @can-continue="canContinue = $event"
        />

        <div class="shrink-0 border-t bg-background-100 p-2">
          <div v-if="canContinue" class="flex justify-end">
            <PButton size="xs" :loading="busy" @click="continueRun">
              <ITablerPlayerPlay class="size-em" />
              {{ t('rightPanel.subagent.continue') }}
            </PButton>
          </div>

          <div class="flex items-center gap-1.5">
            <PInput
              v-model="draft"
              class="min-w-0 flex-1"
              :placeholder="
                streaming
                  ? t('rightPanel.subagent.steerPlaceholder')
                  : t('rightPanel.subagent.messagePlaceholder')
              "
              @keydown.enter.exact.prevent="send(streaming ? 'steer' : 'send')"
            />

            <PButton
              v-if="streaming"
              variant="ghost"
              :disabled="!draft.trim() || busy"
              @click="send('steer')"
            >
              {{ t('rightPanel.subagent.steer') }}
            </PButton>

            <PButton :disabled="!draft.trim() || busy" @click="send(streaming ? 'queue' : 'send')">
              <ITablerSend class="size-em" />
            </PButton>
          </div>
        </div>
      </template>
    </template>
  </div>
</template>
