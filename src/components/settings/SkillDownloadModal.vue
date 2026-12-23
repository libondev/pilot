<script setup lang="ts">
import type { RemoteSkillCatalog, SkillInstallRequest } from '../../../shared/settings/skills.js'
import type { WorkspaceLocation } from '../../../shared/workspace/connections.js'
import { useMessage } from 'pxd/composables/use-message'
import { computed, shallowRef, watch } from 'vue'
import { errorPayload } from '../../../shared/core/app-error.js'
import { localConnectionId } from '../../../shared/workspace/connections.js'
import { lastChat } from '../../composables/chat/state.js'
import { useSettingsWorkspaces } from '../../composables/settings/use-settings-workspaces.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'

// Two steps: the source is read and its skills listed, then only the ones kept are written. A
// repository of ten skills is a menu, and installing all of them would be a surprise.

const open = defineModel<boolean>({ required: true })

const emit = defineEmits<{ installed: [] }>()

const { t } = useI18n()
const showMessage = useMessage

const workspaces = useSettingsWorkspaces()

const source = shallowRef('')
const scope = shallowRef<'global' | 'workspace'>('global')
const workspaceId = shallowRef('')
const catalog = shallowRef<RemoteSkillCatalog | null>(null)
const picked = shallowRef<string[]>([])
const scanning = shallowRef(false)
const installing = shallowRef(false)
// The exact request the user was warned about; only a repeat of it may replace installed skills
const overwriteFor = shallowRef('')

const foundParams = computed(() => ({
  count: catalog.value?.skills.length ?? 0,
  source: catalog.value?.source.input ?? '',
  ref: catalog.value?.source.ref ?? catalog.value?.source.commit ?? 'HEAD',
}))

const choiceOptions = computed(() =>
  (catalog.value?.skills ?? []).map((skill) => ({
    label: skill.name,
    value: skill.id,
    description: skill.description,
  })),
)

const scopeOptions = computed(() => [
  { value: 'global', label: t('settings.skills.download.scopeGlobal') },
  { value: 'workspace', label: t('settings.skills.download.scopeWorkspace') },
])

const workspaceOptions = computed(() =>
  workspaces.value.map((entry) => ({ value: entry.id, label: entry.name })),
)

const roots = computed<WorkspaceLocation[]>(() => {
  const workspace = workspaces.value.find((entry) => entry.id === workspaceId.value)

  if (!workspace) {
    return []
  }

  return (
    workspace.locations ??
    workspace.roots.map((path) => ({ connectionId: localConnectionId, path }))
  )
})

const workspaceMissing = computed(() => scope.value === 'workspace' && !roots.value.length)

// The conversation last opened is the workspace the user means; the first saved one is the fallback
watch(
  open,
  (visible) => {
    if (!visible) {
      return
    }

    source.value = ''
    catalog.value = null
    picked.value = []
    overwriteFor.value = ''
    scope.value = 'global'

    const recent = lastChat.value?.containerId
    const known = workspaces.value.some((entry) => entry.id === recent)

    workspaceId.value = known ? (recent ?? '') : (workspaces.value[0]?.id ?? '')
  },
  { immediate: true },
)

// A list belongs to the text that produced it: editing the source drops it, so the button can never
// install skills the dialog no longer shows.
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
  catalog.value = null
  picked.value = []
  overwriteFor.value = ''

  try {
    const result = await api.skills.preview(text)

    catalog.value = result
    picked.value = result.skills.map((skill) => skill.id)
  } catch (cause) {
    showMessage(errorText(cause), { variant: 'error' })
  } finally {
    scanning.value = false
  }
}

const install = async () => {
  const text = source.value.trim()

  if (!api || !catalog.value || !picked.value.length || installing.value) {
    return
  }

  installing.value = true

  const request: SkillInstallRequest = {
    source: text,
    ids: [...picked.value],
    scope: scope.value,
    ...(scope.value === 'workspace' ? { roots: [...roots.value] } : {}),
  }
  const key = JSON.stringify(request)

  try {
    await api.skills.install({ ...request, overwrite: overwriteFor.value === key })
    emit('installed')
    open.value = false
  } catch (cause) {
    // The main process named the installed skills this request would replace
    if (errorPayload(cause)?.code === 'skills.exists') {
      overwriteFor.value = key
    }

    showMessage(errorText(cause), { variant: 'error' })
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
    :heading="t('settings.skills.download.title')"
    :subtitle="t('settings.skills.download.subtitle')"
    :close-on-outside-click="false"
    :close-on-press-escape="!installing && !scanning"
  >
    <div class="space-y-4">
      <PFormItem :label="t('settings.skills.download.source')" label-class="text-xs font-medium">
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
      </PFormItem>

      <div class="grid gap-2 sm:grid-cols-2">
        <PFormItem :label="t('settings.skills.download.scope')" label-class="text-xs font-medium">
          <PSelect v-model="scope" class="w-full" :options="scopeOptions" />
        </PFormItem>

        <PFormItem
          v-if="scope === 'workspace'"
          :label="t('settings.skills.download.workspace')"
          label-class="text-xs font-medium"
        >
          <PSelect v-model="workspaceId" class="w-full" :options="workspaceOptions" />
        </PFormItem>
      </div>

      <p v-if="scope === 'workspace' && roots.length > 1" class="text-xs text-foreground-secondary">
        {{ t('settings.skills.download.roots', { count: roots.length }, roots.length) }}
      </p>

      <PAlert v-if="workspaceMissing" :text="t('settings.skills.download.workspaceMissing')" />

      <div v-if="catalog" class="space-y-2">
        <p class="text-xs text-foreground-secondary">
          {{ t('settings.skills.download.found', foundParams, catalog.skills.length) }}
        </p>

        <p v-if="catalog.skipped" class="text-xs text-foreground-secondary">
          {{ t('settings.skills.download.skipped', { count: catalog.skipped }, catalog.skipped) }}
        </p>

        <PChoicebox
          v-model="picked"
          :options="choiceOptions"
          :aria-label="t('settings.skills.download.title')"
          direction="vertical"
          multiple
        />
      </div>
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
