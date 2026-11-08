<script setup lang="ts">
import type { RemoteSkillCatalog, SkillInstallRequest } from '../../../shared/settings/skills.js'
import { computed, ref, watch } from 'vue'
import { lastChat } from '../../composables/chat/state.js'
import { useSettingsWorkspaces } from '../../composables/settings/use-settings-workspaces.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'

/**
 * Two steps, because one is not enough to be honest: the source is read first and its skills listed,
 * then the ones the user kept are written. A repository of ten skills is a menu, and a dialog that
 * silently installed all ten would be a surprise rather than a download.
 */

const open = defineModel<boolean>({ required: true })

const emit = defineEmits<{ installed: [] }>()

const { t } = useI18n()

const workspaces = useSettingsWorkspaces()

const source = ref('')
const scope = ref<'global' | 'workspace'>('global')
const workspaceId = ref('')
const catalog = ref<RemoteSkillCatalog | null>(null)
const picked = ref<string[]>([])
const scanning = ref(false)
const installing = ref(false)
const error = ref('')

const scopeOptions = computed(() => [
  { value: 'global', label: t('settings.skills.download.scopeGlobal') },
  { value: 'workspace', label: t('settings.skills.download.scopeWorkspace') },
])

const workspaceOptions = computed(() =>
  workspaces.value.map((entry) => ({ value: entry.id, label: entry.name })),
)

const root = computed(
  () => workspaces.value.find((entry) => entry.id === workspaceId.value)?.roots[0] ?? '',
)

const workspaceMissing = computed(() => scope.value === 'workspace' && !root.value)

// The conversation last opened is the workspace the user means; the first saved one is the fallback
watch(open, (visible) => {
  if (!visible) {
    return
  }

  source.value = ''
  catalog.value = null
  picked.value = []
  error.value = ''
  scope.value = 'global'

  const recent = lastChat.value?.containerId
  const known = workspaces.value.some((entry) => entry.id === recent)

  workspaceId.value = known ? (recent ?? '') : (workspaces.value[0]?.id ?? '')
})

// A list belongs to the text that produced it: editing the source drops it, so the button can never
// install skills the dialog is no longer showing
watch(source, () => {
  catalog.value = null
  picked.value = []
})

const scan = async () => {
  const text = source.value.trim()

  if (!api || !text || scanning.value) {
    return
  }

  scanning.value = true
  error.value = ''
  catalog.value = null
  picked.value = []

  try {
    const result = await api.skills.preview(text)

    catalog.value = result
    picked.value = result.skills.map((skill) => skill.id)
  } catch (cause) {
    error.value = errorText(cause)
  } finally {
    scanning.value = false
  }
}

const toggle = (id: string) => {
  picked.value = picked.value.includes(id)
    ? picked.value.filter((entry) => entry !== id)
    : [...picked.value, id]
}

const install = async () => {
  const text = source.value.trim()

  if (!api || !catalog.value || !picked.value.length || installing.value) {
    return
  }

  installing.value = true
  error.value = ''

  try {
    const request: SkillInstallRequest = {
      source: text,
      ids: [...picked.value],
      scope: scope.value,
      ...(scope.value === 'workspace' ? { root: root.value } : {}),
    }

    await api.skills.install(request)
    emit('installed')
    open.value = false
  } catch (cause) {
    error.value = errorText(cause)
  } finally {
    installing.value = false
  }
}
</script>

<template>
  <PModal
    v-model="open"
    closeable
    width="36rem"
    content-class="scrollbar-gutter-stable"
    :title="t('settings.skills.download.title')"
    :subtitle="t('settings.skills.download.subtitle')"
    :close-on-click-overlay="false"
    :close-on-press-escape="!installing && !scanning"
  >
    <div class="space-y-4">
      <label class="block">
        <span class="mbe-1.5 block text-xs font-medium text-foreground">
          {{ t('settings.skills.download.source') }}
        </span>

        <div class="flex items-center gap-2">
          <PInput
            v-model.trim="source"
            autofocus
            autocomplete="off"
            :placeholder="t('settings.skills.download.sourcePlaceholder')"
            @keydown.enter="scan"
          />

          <PButton :loading="scanning" :disabled="!source.trim()" @click="scan">
            {{ t('settings.skills.download.check') }}
          </PButton>
        </div>
      </label>

      <div class="grid grid-cols-2 gap-3">
        <label class="block">
          <span class="mbe-1.5 block text-xs font-medium text-foreground">
            {{ t('settings.skills.download.scope') }}
          </span>

          <PSelect v-model="scope" class="w-full" :options="scopeOptions" />
        </label>

        <label v-if="scope === 'workspace'" class="block">
          <span class="mbe-1.5 block text-xs font-medium text-foreground">
            {{ t('settings.skills.download.workspace') }}
          </span>

          <PSelect v-model="workspaceId" class="w-full" :options="workspaceOptions" />
        </label>
      </div>

      <PNote v-if="workspaceMissing" :text="t('settings.skills.download.workspaceMissing')" />

      <div v-if="catalog" class="space-y-2">
        <p class="text-xs text-foreground-secondary">
          {{
            t(
              'settings.skills.download.found',
              { count: catalog.skills.length, repo: catalog.repo, ref: catalog.ref },
              catalog.skills.length,
            )
          }}
        </p>

        <div class="max-h-64 divide-y overflow-auto rounded-lg border bg-background-100">
          <div
            v-for="skill in catalog.skills"
            :key="skill.id"
            class="flex items-start gap-2.5 p-2.5"
          >
            <PCheckbox
              :model-value="picked.includes(skill.id)"
              :aria-label="skill.name"
              @change="toggle(skill.id)"
            />

            <div class="min-w-0">
              <p class="text-sm text-foreground">{{ skill.name }}</p>

              <p v-if="skill.description" class="text-xs text-foreground-secondary">
                {{ skill.description }}
              </p>
            </div>
          </div>
        </div>
      </div>

      <PNote v-if="error" variant="error" :text="error" />
    </div>

    <template #footer>
      <PButton :disabled="installing" @click="open = false">
        {{ t('settings.skills.download.cancel') }}
      </PButton>

      <PButton
        variant="primary"
        :loading="installing"
        :disabled="!picked.length || workspaceMissing"
        @click="install"
      >
        {{ t('settings.skills.download.install') }}
      </PButton>
    </template>
  </PModal>
</template>
