<script setup lang="ts">
import type { SharedTask, SharedTaskStatus } from '../../../shared/chat/chat.js'
import type { TagVariant } from 'pxd'
import { computed } from 'vue'
import ITablerAlertTriangle from '~icons/tabler/alert-triangle'

const props = defineProps<{
  tasks: readonly SharedTask[]
}>()

const { t } = useI18n()

const byId = computed(() => new Map(props.tasks.map((task) => [task.id, task])))

const statusVariant: Record<SharedTaskStatus, TagVariant> = {
  pending: 'gray-subtle',
  in_progress: 'blue-subtle',
  blocked: 'amber-subtle',
  done: 'green-subtle',
}

const normalizeTaskPath = (raw: string): string =>
  raw.trim().replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '')

const pathsOverlap = (left: string, right: string): boolean =>
  left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`)

const conflictFilesByTask = computed(() => {
  const result = new Map<number, Set<string>>()

  for (const task of props.tasks) {
    if (task.status === 'done' || !task.files?.length) {
      continue
    }

    for (const other of props.tasks) {
      if (other.id === task.id || other.status === 'done' || !other.files?.length) {
        continue
      }

      for (const file of task.files) {
        const normalizedFile = normalizeTaskPath(file)

        for (const otherFile of other.files) {
          if (pathsOverlap(normalizedFile, normalizeTaskPath(otherFile))) {
            let set = result.get(task.id)

            if (!set) {
              set = new Set()
              result.set(task.id, set)
            }

            set.add(file)
          }
        }
      }
    }
  }

  return result
})

const hasConflict = (taskId: number, file: string) =>
  conflictFilesByTask.value.get(taskId)?.has(file) === true

const depTagVariant = (depId: number) =>
  byId.value.get(depId)?.status === 'done' ? 'green-subtle' : 'amber-subtle'
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div
      v-if="!tasks.length"
      class="flex flex-1 items-center justify-center p-4 text-sm text-foreground-secondary"
    >
      {{ t('rightPanel.shared.tasks.empty') }}
    </div>

    <div v-else class="min-h-0 flex-1 overflow-y-auto divide-y">
      <div v-for="task in tasks" :key="task.id" class="flex flex-col gap-1.5 p-2.5">
        <div class="flex items-start gap-2">
          <span class="shrink-0 pt-0.5 font-mono text-xs text-foreground-secondary">
            #{{ task.id }}
          </span>

          <span
            class="min-w-0 flex-1 text-sm leading-snug break-words"
            :class="task.status === 'done' ? 'line-through text-foreground-secondary' : ''"
          >
            {{ task.title }}
          </span>

          <PTag size="sm" class="shrink-0" :variant="statusVariant[task.status]">
            {{ t(`rightPanel.shared.tasks.status.${task.status}`) }}
          </PTag>
        </div>

        <p v-if="task.description" class="ps-6 text-xs text-foreground-secondary break-words">
          {{ task.description }}
        </p>

        <p v-if="task.note" class="ps-6 text-xs text-foreground-secondary break-words">
          {{ task.note }}
        </p>

        <div
          v-if="task.owner || task.dependsOn?.length || task.files?.length"
          class="flex flex-wrap items-center gap-1 ps-6"
        >
          <PTag v-if="task.owner" size="sm" variant="blue-subtle"> @{{ task.owner }} </PTag>

          <PTag
            v-for="depId in task.dependsOn ?? []"
            :key="`dep-${depId}`"
            size="sm"
            :variant="depTagVariant(depId)"
            :title="byId.get(depId)?.title"
          >
            ← #{{ depId }}
          </PTag>

          <PTag
            v-for="file in task.files ?? []"
            :key="`file-${file}`"
            size="sm"
            :variant="hasConflict(task.id, file) ? 'amber-subtle' : 'gray-subtle'"
            :title="hasConflict(task.id, file) ? t('rightPanel.shared.tasks.fileConflict') : file"
            class="font-mono"
          >
            <template v-if="hasConflict(task.id, file)" #prefix>
              <ITablerAlertTriangle class="size-em" />
            </template>
            {{ file }}
          </PTag>
        </div>
      </div>
    </div>
  </div>
</template>
