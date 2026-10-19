<script lang="ts" setup>
import { computed, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { chatSessions, initChat } from '../../composables/use-chat.js'

defineOptions({
  name: 'AppSidebar',
})

const { t } = useI18n()
const route = useRoute()

const activeId = computed(() => {
  const id = (route.params as Record<string, unknown>).id

  return typeof id === 'string' ? id : ''
})

onMounted(() => {
  void initChat()
})
</script>

<template>
  <div class="size-full flex flex-col bg-background-200">
    <div class="p-2 border-b">
      <PLinkButton full-width variant="ghost" :text="t('chat.newChat')" href="/">
        <template #prefix>
          <ITablerPlus />
        </template>
      </PLinkButton>
    </div>

    <nav class="flex-1 min-h-0 overflow-y-auto p-2 space-y-0.5">
      <RouterLink
        v-for="session in chatSessions"
        :key="session.id"
        :to="`/sessions/${session.id}`"
        class="block truncate rounded-md px-2 py-1.5 text-sm"
        :class="
          activeId === session.id
            ? 'bg-background-100 text-foreground'
            : 'text-foreground-secondary hover:bg-background-100 hover:text-foreground'
        "
      >
        {{ session.title || t('chat.untitled') }}
      </RouterLink>

      <p v-if="!chatSessions.length" class="px-2 py-1.5 text-xs text-foreground-secondary">
        {{ t('chat.noSessions') }}
      </p>
    </nav>

    <div class="p-2 border-t">
      <PLinkButton full-width variant="ghost" :text="t('sidebar.settings')" href="/settings">
        <template #prefix>
          <ITablerSettings />
        </template>
      </PLinkButton>
    </div>
  </div>
</template>
