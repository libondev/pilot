<script setup lang="ts">
import type { Agent, AgentRow, AgentToolMode } from '../../../shared/agents/profile.js'
import type { SkillRow } from '../../../shared/settings/skills.js'
import type { SettingsWorkspace } from '../../../shared/settings/workspaces.js'
import type { ToolGroup, ToolInfo } from '../../../shared/tools/tool-catalog.js'
import { computed, ref, watch } from 'vue'
import { agentToolModeValues, emptyAgentProfile } from '../../../shared/agents/profile.js'
import { parseModelValue, modelValueOf, sameModel } from '../../../shared/chat/chat.js'
import { availableModels, chatModelOptions } from '../../composables/chat/catalog.js'
import { lastChat } from '../../composables/chat/state.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { plain } from '../../ipc/plain.js'
import InfoHint from '../common/InfoHint.vue'
import SettingRow from './SettingRow.vue'

const props = defineProps<{
  agent: AgentRow | null
  workspaces: SettingsWorkspace[]
}>()

const emits = defineEmits<{
  saved: [row: AgentRow]
  deleted: []
}>()

const open = defineModel<boolean>('open', { required: true })

const { t, te } = useI18n()

const draft = ref<Agent | null>(null)
const saving = ref(false)
const error = ref('')

const scope = ref<'global' | 'workspace'>('global')
const workspaceId = ref('')

const tools = ref<ToolInfo[]>([])
const skills = ref<SkillRow[]>([])

const isNew = computed(() => !props.agent)
const writable = computed(() => props.agent?.writable !== false)
const deletable = computed(() => props.agent?.source === 'global' && props.agent.writable)

const scopeOptions = computed(() => [
  { value: 'global', label: t('settings.agents.target.global') },
  { value: 'workspace', label: t('settings.agents.target.workspace') },
])

const workspaceOptions = computed(() =>
  props.workspaces.map((entry) => ({ value: entry.id, label: entry.name })),
)

const targetWorkspace = computed(
  () => props.workspaces.find((entry) => entry.id === workspaceId.value) ?? null,
)

const targetRootCount = computed(() => targetWorkspace.value?.roots.length ?? 0)

const workspaceMissing = computed(
  () => isNew.value && scope.value === 'workspace' && targetRootCount.value === 0,
)

const blank = (): Agent => ({
  id: crypto.randomUUID(),
  name: t('settings.agents.defaultName'),
  description: '',
  model: null,
  prompt: '',
  profile: emptyAgentProfile(),
})

const prepare = async () => {
  const agent = props.agent

  draft.value = agent
    ? {
        id: agent.id,
        name: agent.name,
        description: agent.description,
        model: agent.model,
        prompt: agent.prompt,
        profile: {
          ...emptyAgentProfile(),
          ...agent.profile,
          tools: { ...agent.profile.tools },
          skillNames: [...agent.profile.skillNames],
        },
      }
    : blank()

  error.value = ''

  // The conversation last opened is the workspace the user means; the first saved one is the fallback
  const recent = lastChat.value?.containerId
  const known = props.workspaces.some((entry) => entry.id === recent)

  scope.value = 'global'
  workspaceId.value = known ? (recent ?? '') : (props.workspaces[0]?.id ?? '')

  if (!api) {
    return
  }

  try {
    const [toolRows, skillRows] = await Promise.all([
      api.tools.list(),
      api.skills.list(plain(props.workspaces)),
    ])

    tools.value = toolRows
    skills.value = skillRows
  } catch {
    // The pickers stay empty; the fields the file already holds are untouched
  }
}

watch(open, (value) => {
  if (value) {
    void prepare()
  }
})

const update = (patch: Partial<Agent>) => {
  if (draft.value) {
    draft.value = { ...draft.value, ...patch }
  }
}

const updateProfile = (patch: Partial<Agent['profile']>) => {
  const agent = draft.value

  if (agent) {
    draft.value = { ...agent, profile: { ...agent.profile, ...patch } }
  }
}

const setText = (field: 'name' | 'description' | 'prompt', value: unknown) => {
  if (typeof value === 'string') {
    update({ [field]: value })
  }
}

const commit = async () => {
  const current = draft.value

  if (!current || !api) {
    return
  }

  saving.value = true
  error.value = ''

  try {
    const agent = { ...current, name: current.name.trim() || t('settings.agents.defaultName') }
    const target = scope.value === 'workspace' ? targetWorkspace.value : null
    const row = props.agent
      ? await api.agents.save(props.agent.path, plain(agent))
      : await api.agents.create(plain(agent), target ? plain(target) : null)

    emits('saved', row)
    open.value = false
  } catch (cause) {
    error.value = errorText(cause)
  } finally {
    saving.value = false
  }
}

const remove = async () => {
  const agent = props.agent

  if (!agent || !deletable.value || !api) {
    return
  }

  saving.value = true
  error.value = ''

  try {
    await api.agents.delete(agent.path)
    emits('deleted')
    open.value = false
  } catch (cause) {
    error.value = errorText(cause)
  } finally {
    saving.value = false
  }
}

const modelOptions = computed(() => {
  const options = [{ value: '', label: t('settings.agents.model.none') }, ...chatModelOptions.value]
  const model = draft.value?.model
  const value = modelValueOf(model)

  // A model this machine no longer has stays listed, so the file's choice is visible and survives a
  // save instead of silently showing as "not set"
  if (model && value && !availableModels.value.some((entry) => sameModel(entry, model))) {
    options.push({
      value,
      label: t('settings.agents.model.unavailable', { model: value }),
    })
  }

  return options
})

const draftModelValue = computed(() => modelValueOf(draft.value?.model))

const setModel = (value: unknown) => {
  update({ model: typeof value === 'string' ? parseModelValue(value) : null })
}

const setTool = (name: string, value: unknown) => {
  const mode = agentToolModeValues.find((entry) => entry === value)

  if (draft.value && mode) {
    updateProfile({ tools: { ...draft.value.profile.tools, [name]: mode } })
  }
}

const toolModeOf = (name: string): AgentToolMode => draft.value?.profile.tools[name] ?? 'inherit'

/** Locked tools are always available, and a tool turned off globally cannot be reopened by a file. */
const isReadOnly = (row: ToolInfo) => row.locked === true || row.mode === 'off'

const hintOf = (row: ToolInfo) =>
  row.locked
    ? t('settings.tools.locked')
    : row.mode === 'off'
      ? t('settings.agents.tools.offGlobally')
      : ''

const shownModeOf = (row: ToolInfo): AgentToolMode =>
  row.locked ? 'always' : row.mode === 'off' ? 'off' : toolModeOf(row.name)

const modeOptions = computed(() =>
  agentToolModeValues.map((mode) => ({
    value: mode,
    label: t(`settings.agents.toolModes.${mode}`),
  })),
)

const groupOrder: ToolGroup[] = ['workspace', 'web', 'app', 'chat', 'mcp']

const groupedTools = computed(() =>
  groupOrder
    .map((group) => ({ group, tools: tools.value.filter((entry) => entry.group === group) }))
    .filter((entry) => entry.tools.length > 0),
)

const labelKey = (name: string) => `tools.${name}.label`
const descriptionKey = (name: string) => `tools.${name}.description`

const labelOf = (row: ToolInfo) => {
  const key = labelKey(row.name)

  return te(key) ? t(key) : (row.displayName ?? row.name)
}

const descriptionOf = (row: ToolInfo) => {
  const key = descriptionKey(row.name)

  return te(key) ? t(key) : (row.description ?? '')
}

const skillScopeOptions = computed(() => [
  { value: 'inherit', label: t('settings.agents.skills.scope.all') },
  { value: 'only', label: t('settings.agents.skills.scope.mine') },
])

const instructionScopeOptions = computed(() => [
  { value: 'inherit', label: t('settings.agents.instructions.scope.all') },
  { value: 'only', label: t('settings.agents.instructions.scope.body') },
])

const skillOptions = computed(() => {
  const names = new Set([
    ...skills.value.map((skill) => skill.name),
    ...(draft.value?.profile.skillNames ?? []),
  ])

  return [...names].map((name) => ({ value: name, label: name }))
})

const setSkills = (value: unknown) => {
  updateProfile({
    skillNames: Array.isArray(value)
      ? value.filter((entry): entry is string => typeof entry === 'string')
      : [],
  })
}

const setSkillScope = (value: unknown) => {
  updateProfile({ skillScope: value === 'only' ? 'only' : 'inherit' })
}

const setInstructionScope = (value: unknown) => {
  updateProfile({ instructionScope: value === 'only' ? 'only' : 'inherit' })
}
</script>

<template>
  <PModal
    v-model="open"
    closeable
    width="42rem"
    content-class="scrollbar-gutter-stable"
    :title="isNew ? t('settings.agents.addTitle') : t('settings.agents.editTitle')"
    :close-on-click-overlay="false"
    :close-on-press-escape="!saving"
  >
    <div v-if="draft" class="space-y-4 -me-1.5">
      <div v-if="isNew" class="grid grid-cols-2 gap-3">
        <label class="block">
          <span class="mbe-1.5 block text-xs font-medium text-foreground">
            {{ t('settings.agents.target.label') }}
          </span>

          <PSelect v-model="scope" class="w-full" :options="scopeOptions" />
        </label>

        <label v-if="scope === 'workspace'" class="block">
          <span class="mbe-1.5 block text-xs font-medium text-foreground">
            {{ t('settings.agents.target.workspaceLabel') }}
          </span>

          <PSelect v-model="workspaceId" class="w-full" :options="workspaceOptions" />
        </label>
      </div>

      <p
        v-if="isNew && scope === 'workspace' && targetRootCount > 1"
        class="text-xs text-foreground-secondary"
      >
        {{ t('settings.agents.target.roots', { count: targetRootCount }) }}
      </p>

      <PNote v-if="workspaceMissing" :text="t('settings.agents.target.workspaceMissing')" />

      <div class="grid gap-4 sm:grid-cols-2">
        <label class="block">
          <span class="mbe-1.5 flex items-center gap-1 text-xs font-medium text-foreground">
            {{ t('settings.agents.name.label') }}
            <InfoHint
              :label="t('settings.agents.name.label')"
              :text="t('settings.agents.name.hint')"
            />
          </span>

          <PInput
            :model-value="draft.name"
            :max-length="120"
            :placeholder="t('settings.agents.name.placeholder')"
            @update:model-value="setText('name', $event)"
          />
        </label>

        <label class="block">
          <span class="mbe-1.5 flex items-center gap-1 text-xs font-medium text-foreground">
            {{ t('settings.agents.model.label') }}
            <InfoHint
              :label="t('settings.agents.model.label')"
              :text="t('settings.agents.model.hint')"
            />
          </span>

          <PSelect
            class="w-full"
            :model-value="draftModelValue"
            :options="modelOptions"
            @update:model-value="setModel"
          />
        </label>
      </div>

      <label class="block">
        <span class="mbe-1.5 flex items-center gap-1 text-xs font-medium text-foreground">
          {{ t('settings.agents.description.label') }}
          <InfoHint
            :label="t('settings.agents.description.label')"
            :text="t('settings.agents.description.hint')"
          />
        </span>

        <PInput
          :model-value="draft.description"
          :max-length="500"
          :placeholder="t('settings.agents.description.placeholder')"
          @update:model-value="setText('description', $event)"
        />
      </label>

      <label class="block">
        <span class="mbe-1.5 flex items-center gap-1 text-xs font-medium text-foreground">
          {{ t('settings.agents.prompt.label') }}
          <InfoHint
            :label="t('settings.agents.prompt.label')"
            :text="t('settings.agents.prompt.hint')"
          />
        </span>

        <PTextarea
          :model-value="draft.prompt"
          :rows="8"
          :max-length="20000"
          trim-overflow
          show-word-limit
          :placeholder="t('settings.agents.prompt.placeholder')"
          @update:model-value="setText('prompt', $event)"
        />
      </label>

      <div class="grid gap-4 sm:grid-cols-2">
        <div class="flex flex-col gap-1.5">
          <span class="flex items-center gap-1 text-xs font-medium text-foreground">
            {{ t('settings.agents.instructions.label') }}
            <InfoHint
              :label="t('settings.agents.instructions.label')"
              :text="t('settings.agents.instructions.hint')"
            />
          </span>

          <PSelect
            :model-value="draft.profile.instructionScope"
            :options="instructionScopeOptions"
            @update:model-value="setInstructionScope"
          />
        </div>

        <div class="flex flex-col gap-1.5">
          <span class="flex items-center gap-1 text-xs font-medium text-foreground">
            {{ t('settings.agents.skills.label') }}
            <InfoHint
              :label="t('settings.agents.skills.label')"
              :text="t('settings.agents.skills.hint')"
            />
          </span>

          <PSelect
            :model-value="draft.profile.skillScope"
            :options="skillScopeOptions"
            @update:model-value="setSkillScope"
          />
        </div>
      </div>

      <PSelect
        v-if="draft.profile.skillScope === 'only'"
        multiple
        filterable
        class="w-full"
        :placeholder="t('settings.agents.skills.pick')"
        :options="skillOptions"
        :model-value="draft.profile.skillNames"
        @update:model-value="setSkills"
      />

      <div class="flex flex-col gap-2">
        <div class="flex items-center gap-1">
          <span class="text-xs font-medium text-foreground">
            {{ t('settings.agents.tools.label') }}
          </span>

          <InfoHint
            :label="t('settings.agents.tools.label')"
            :text="t('settings.agents.tools.hint')"
          />
        </div>

        <div class="divide-y rounded-lg border bg-background-100">
          <div v-for="group in groupedTools" :key="group.group" class="p-1.5">
            <h4 class="py-1 px-1 text-xs font-medium text-foreground-secondary">
              {{ t(`settings.tools.groups.${group.group}`) }}
            </h4>

            <SettingRow
              v-for="tool in group.tools"
              :key="tool.name"
              :label="labelOf(tool)"
              :description="descriptionOf(tool)"
              :hint="hintOf(tool)"
              class="py-1.5! px-1!"
            >
              <PSelect
                size="sm"
                class="w-40"
                :model-value="shownModeOf(tool)"
                :options="modeOptions"
                :disabled="isReadOnly(tool)"
                @update:model-value="setTool(tool.name, $event)"
              />
            </SettingRow>
          </div>
        </div>
      </div>

      <PNote v-if="error" variant="error" :text="error" />
    </div>

    <template #footer>
      <PButton
        v-if="deletable"
        variant="ghost"
        class="me-auto text-red-900"
        :title="t('settings.agents.removeHint')"
        :disabled="saving"
        @click="remove"
      >
        {{ t('settings.agents.remove') }}
      </PButton>

      <PButton :disabled="saving" @click="open = false">
        {{ t('settings.agents.cancel') }}
      </PButton>

      <PButton
        v-if="writable"
        variant="primary"
        :loading="saving"
        :disabled="workspaceMissing"
        @click="commit"
      >
        {{ isNew ? t('settings.agents.create') : t('settings.agents.save') }}
      </PButton>
    </template>
  </PModal>
</template>
