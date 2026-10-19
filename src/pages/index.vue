<script setup lang="ts">
import type { ChatModelRef } from '../../shared/chat.js'
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import ModelSelect from '../components/chat/ModelSelect.vue'
import {
  availableModels,
  chatCatalog,
  chatCatalogLoading,
  chatError,
  createChat,
  initChat,
} from '../composables/use-chat.js'
import { errorText } from '../i18n/errors.js'

const router = useRouter()
const { t } = useI18n()

const selected = ref<ChatModelRef | null>(null)
const creating = ref(false)
const error = ref('')

const pickDefault = () => {
  if (selected.value) {
    return
  }

  const first = availableModels.value[0]

  if (first) {
    selected.value = { providerId: first.providerId, modelId: first.modelId }
  }
}

watch(availableModels, pickDefault, { immediate: true })

onMounted(async () => {
  await initChat()
  pickDefault()
})

const start = async () => {
  if (!selected.value || creating.value) {
    return
  }

  creating.value = true
  error.value = ''

  try {
    const id = await createChat(selected.value)

    if (id) {
      await router.push(`/sessions/${id}`)
    } else {
      error.value = t('chat.startFailed')
    }
  } finally {
    creating.value = false
  }
}

const modelUnavailable = computed(() => !chatCatalogLoading.value && !availableModels.value.length)
</script>

<template>
  <section class="min-h-full flex items-center justify-center overflow-y-auto p-6">
    <div class="w-full max-w-md space-y-4">
      <div class="space-y-1">
        <h1 class="text-2xl font-semibold text-foreground">{{ t('chat.welcome') }}</h1>

        <p class="text-sm text-foreground-secondary">{{ t('chat.welcomeHint') }}</p>
      </div>

      <ModelSelect v-model="selected" :disabled="creating" />

      <PButton
        full-width
        variant="primary"
        :loading="creating"
        :disabled="!selected"
        @click="start"
      >
        {{ t('chat.newChat') }}
      </PButton>

      <PNote v-if="chatCatalog.error" variant="error">{{ errorText(chatCatalog.error) }}</PNote>

      <PNote v-else-if="modelUnavailable" variant="warning">
        {{ t('chat.noModels') }}

        <template #action>
          <PLinkButton href="/settings" size="sm">{{ t('chat.configure') }}</PLinkButton>
        </template>
      </PNote>

      <PNote v-if="chatError" variant="error">{{ chatError }}</PNote>
      <PNote v-else-if="error" variant="error">{{ error }}</PNote>
    </div>
  </section>
</template>
