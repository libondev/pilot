<script setup lang="ts">
import type { Agent, AgentRow } from '../../../shared/agents/profile.js'
import type { SkillRow } from '../../../shared/settings/skills.js'
import type { SettingsWorkspace } from '../../../shared/settings/workspaces.js'
import type { ToolGroup, ToolInfo } from '../../../shared/tools/tool-catalog.js'
import { isNil } from 'pxd/utils/is'
import { computed, shallowRef, watch } from 'vue'
import { agentToolModeValues, emptyAgentProfile } from '../../../shared/agents/profile.js'
import { parseModelValue, modelValueOf, sameModel } from '../../../shared/chat/chat.js'
import { plain } from '../../../shared/ipc/plain.js'
import {
  isMcpToolPattern,
  toolModeFor,
  toolPatternMatches,
} from '../../../shared/tools/tool-catalog.js'
import { availableModels, chatModelOptions } from '../../composables/chat/catalog.js'
import { lastChat } from '../../composables/chat/state.js'
import { useToolLabel } from '../../composables/use-tool-label.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import InfoHint from '../common/InfoHint.vue'
import SettingRow from './SettingRow.vue'

const props = defineProps<{
  agent: AgentRow | null
  preset?: AgentRow | null
  workspaces: SettingsWorkspace[]
}>()

const emits = defineEmits<{
  saved: [row: AgentRow]
  deleted: []
}>()

const open = defineModel<boolean>('open', { required: true })

const { t, te } = useI18n()

// Every edit replaces the draft; shallow keeps what PForm clones free of nested proxies
const draft = shallowRef<Agent | null>(null)
const saving = shallowRef(false)
const error = shallowRef('')

const scope = shallowRef<'global' | 'workspace'>('global')
const workspaceId = shallowRef('')

const tools = shallowRef<ToolInfo[]>([])
const skills = shallowRef<SkillRow[]>([])

const isNew = computed(() => !props.agent)
const writable = computed(() => props.agent?.writable !== false)
const deletable = computed(() => props.agent?.source === 'global' && props.agent.writable)
const title = computed(() => {
  if (isNew.value) {
    return t('settings.agents.addTitle')
  }

  if (writable.value) {
    return t('settings.agents.editTitle')
  }

  return t('settings.agents.viewTitle')
})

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
  const preset = props.preset
  // A local deep copy, not an IPC unwrap: the draft must not share references with props.
  const source = plain(agent ?? preset)

  draft.value = source
    ? {
        id: agent ? agent.id : crypto.randomUUID(),
        name: source.name,
        description: source.description,
        model: source.model,
        prompt: source.prompt,
        profile: {
          ...emptyAgentProfile(),
          ...source.profile,
          tools: { ...source.profile.tools },
          skillNames: [...source.profile.skillNames],
        },
      }
    : blank()

  error.value = ''

  // The conversation last opened is the workspace the user means; the first saved one is the fallback
  const recent = lastChat.value?.containerId
  const known = props.workspaces.some((entry) => entry.id === recent)
  // A fork starts in the workspace it came from; a builtin or global one starts global
  const presetWorkspace = !agent && preset ? (preset.workspace?.id ?? null) : null
  const presetKnown = props.workspaces.some((entry) => entry.id === presetWorkspace)

  scope.value = presetKnown ? 'workspace' : 'global'

  if (presetKnown) {
    workspaceId.value = presetWorkspace ?? ''
  } else if (known) {
    workspaceId.value = recent ?? ''
  } else {
    workspaceId.value = props.workspaces[0]?.id ?? ''
  }

  if (!api) {
    return
  }

  try {
    const [toolRows, skillRows] = await Promise.all([
      api.tools.list(),
      api.skills.list(props.workspaces),
    ])

    tools.value = toolRows
    // A name another folder already claims is one choice, and it is the file that name resolves to
    skills.value = skillRows.filter((row) => !row.shadowedBy)
  } catch {
    // The pickers stay empty; the fields the file already holds are untouched
  }
}

watch(open, (value) => {
  if (value) {
    void prepare()
  }
})

// A fork can replace the source while the modal is already open; the draft has to follow it
watch(
  () => [props.agent, props.preset] as const,
  () => {
    if (open.value) {
      void prepare()
    }
  },
)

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
      ? await api.agents.save(props.agent.path, agent)
      : await api.agents.create(agent, target)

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

const mcpPatternFor = (tools: Agent['profile']['tools'], name: string) =>
  Object.keys(tools).find((key) => isMcpToolPattern(key) && toolPatternMatches(key, name))

/** Exact MCP overrides a pattern already covers; clearing one falls back to the pattern. */
const exactMcpOverrides = computed(() => {
  const tools = draft.value?.profile.tools ?? {}

  return Object.keys(tools).filter(
    (name) => !isMcpToolPattern(name) && !isNil(mcpPatternFor(tools, name)),
  )
})

const setTool = (name: string, value: unknown) => {
  const agent = draft.value
  const mode = agentToolModeValues.find((entry) => entry === value)

  if (!agent) {
    return
  }

  const next = { ...agent.profile.tools }

  if (value === 'pattern') {
    if (mcpPatternFor(next, name)) {
      delete next[name]
    } else {
      return
    }
  } else if (!mode) {
    return
  } else if (mode === 'off' && (name === 'mcp__*' || !mcpPatternFor(next, name))) {
    delete next[name]
  } else {
    next[name] = mode
  }

  updateProfile({ tools: next })
}

const clearMcpOverrides = () => {
  const agent = draft.value

  if (!agent || !exactMcpOverrides.value.length) {
    return
  }

  const next = { ...agent.profile.tools }

  for (const name of exactMcpOverrides.value) {
    delete next[name]
  }

  updateProfile({ tools: next })
}

/** `off` takes every name out; a bulk "all" keeps the modes already chosen for a tool. */
const setAllTools = (mode: 'inherit' | 'off') => {
  const agent = draft.value

  if (!agent) {
    return
  }

  if (mode === 'off') {
    updateProfile({ tools: {} })
    return
  }

  const next = { ...agent.profile.tools }

  for (const row of tools.value) {
    if (row.locked !== true && isNil(next[row.name]) && !mcpPatternFor(next, row.name)) {
      next[row.name] = 'inherit'
    }
  }

  updateProfile({ tools: next })
}

const toolModeOf = (name: string) => {
  const tools = draft.value?.profile.tools

  return tools ? (toolModeFor(tools, name) ?? 'off') : 'off'
}

/** Locked tools are always available; every other mode is the agent's choice, global off included. */
const isReadOnly = (row: ToolInfo) => row.locked === true

const hintOf = (row: ToolInfo) => {
  if (row.locked) {
    return t('settings.tools.locked')
  }

  return row.mode === 'off' ? t('settings.agents.tools.offOverridable') : ''
}

const shownModeOf = (row: ToolInfo) => (row.locked ? 'always' : toolModeOf(row.name))

/** The agent's stored modes; `off` is an explicit exclusion when a pattern would cover the tool. */
const modeOptions = computed(() =>
  agentToolModeValues.map((mode) => ({
    value: mode,
    label: t(`settings.agents.toolModes.${mode}`),
  })),
)

/** A per-row reset is offered only when an exact MCP override hides a pattern. */
const modeOptionsFor = (tool: ToolInfo) => {
  const tools = draft.value?.profile.tools

  return tools && !isNil(tools[tool.name]) && mcpPatternFor(tools, tool.name)
    ? [{ value: 'pattern', label: t('settings.agents.toolModes.pattern') }, ...modeOptions.value]
    : modeOptions.value
}

const groupOrder: ToolGroup[] = ['workspace', 'web', 'app', 'chat', 'mcp']

const groupedTools = computed(() =>
  groupOrder
    .map((group) => ({ group, tools: tools.value.filter((entry) => entry.group === group) }))
    .filter((entry) => entry.tools.length > 0),
)

/** Names the file lists but this computer does not register: a typo, or an MCP server that is not connected. */
const unknownTools = computed(() => {
  const known = new Set(tools.value.map((row) => row.name))

  return Object.keys(draft.value?.profile.tools ?? {}).filter(
    (name) => !known.has(name) && !isMcpToolPattern(name),
  )
})

const descriptionKey = (name: string) => `tools.${name}.description`

const toolLabel = useToolLabel()

const labelOf = (row: ToolInfo) => toolLabel(row.name, row.displayName)

const descriptionOf = (row: ToolInfo) => {
  const key = descriptionKey(row.name)

  return te(key) ? t(key) : (row.description ?? '')
}

const skillScopeOptions = computed(() => [
  { value: 'inherit', label: t('settings.agents.skills.scope.all') },
  { value: 'isolated', label: t('settings.agents.skills.scope.mine') },
])

const instructionScopeOptions = computed(() => [
  { value: 'inherit', label: t('settings.agents.instructions.scope.all') },
  { value: 'isolated', label: t('settings.agents.instructions.scope.body') },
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
  updateProfile({ skillScope: value === 'isolated' ? 'isolated' : 'inherit' })
}

const setInstructionScope = (value: unknown) => {
  updateProfile({ instructionScope: value === 'isolated' ? 'isolated' : 'inherit' })
}
</script>

<template>
  <PModal
    v-model="open"
    closeable
    width="42rem"
    content-class="scrollbar-gutter-stable"
    :heading="title"
    :close-on-outside-click="false"
    :close-on-press-escape="!saving"
  >
    <PForm v-if="draft" :model="draft" :disabled="!writable" class="space-y-4 -me-1.5">
      <div v-if="isNew" class="grid gap-2 sm:grid-cols-2">
        <PFormItem>
          <template #label>
            <span class="text-xs font-medium text-foreground">
              {{ t('settings.agents.target.label') }}
            </span>
          </template>

          <PSelect v-model="scope" class="w-full" :options="scopeOptions" />
        </PFormItem>

        <PFormItem v-if="scope === 'workspace'">
          <template #label>
            <span class="text-xs font-medium text-foreground">
              {{ t('settings.agents.target.workspaceLabel') }}
            </span>
          </template>

          <PSelect v-model="workspaceId" class="w-full" :options="workspaceOptions" />
        </PFormItem>
      </div>

      <p
        v-if="isNew && scope === 'workspace' && targetRootCount > 1"
        class="text-xs text-foreground-secondary"
      >
        {{ t('settings.agents.target.roots', { count: targetRootCount }) }}
      </p>

      <PAlert v-if="workspaceMissing" :text="t('settings.agents.target.workspaceMissing')" />

      <div class="grid gap-2 sm:grid-cols-2">
        <PFormItem>
          <template #label>
            <span class="flex items-center gap-1 text-xs font-medium text-foreground">
              {{ t('settings.agents.name.label') }}
              <InfoHint
                :label="t('settings.agents.name.label')"
                :text="t('settings.agents.name.hint')"
              />
            </span>
          </template>

          <PInput
            :model-value="draft.name"
            :max-length="120"
            :placeholder="t('settings.agents.name.placeholder')"
            @update:model-value="setText('name', $event)"
          />
        </PFormItem>

        <PFormItem>
          <template #label>
            <span class="flex items-center gap-1 text-xs font-medium text-foreground">
              {{ t('settings.agents.model.label') }}
              <InfoHint
                :label="t('settings.agents.model.label')"
                :text="t('settings.agents.model.hint')"
              />
            </span>
          </template>

          <PSelect
            class="w-full"
            :model-value="draftModelValue"
            :options="modelOptions"
            @update:model-value="setModel"
          />
        </PFormItem>
      </div>

      <PFormItem>
        <template #label>
          <span class="flex items-center gap-1 text-xs font-medium text-foreground">
            {{ t('settings.agents.description.label') }}
            <InfoHint
              :label="t('settings.agents.description.label')"
              :text="t('settings.agents.description.hint')"
            />
          </span>
        </template>

        <PInput
          :model-value="draft.description"
          :max-length="500"
          :placeholder="t('settings.agents.description.placeholder')"
          @update:model-value="setText('description', $event)"
        />
      </PFormItem>

      <PFormItem>
        <template #label>
          <span class="flex items-center gap-1 text-xs font-medium text-foreground">
            {{ t('settings.agents.prompt.label') }}
            <InfoHint
              :label="t('settings.agents.prompt.label')"
              :text="t('settings.agents.prompt.hint')"
            />
          </span>
        </template>

        <PTextarea
          :model-value="draft.prompt"
          :rows="8"
          :max-length="20000"
          trim-overflow
          show-word-limit
          :placeholder="t('settings.agents.prompt.placeholder')"
          @update:model-value="setText('prompt', $event)"
        />
      </PFormItem>

      <div class="grid gap-2 sm:grid-cols-2">
        <PFormItem>
          <template #label>
            <span class="flex items-center gap-1 text-xs font-medium text-foreground">
              {{ t('settings.agents.instructions.label') }}
              <InfoHint
                :label="t('settings.agents.instructions.label')"
                :text="t('settings.agents.instructions.hint')"
              />
            </span>
          </template>

          <PSelect
            :model-value="draft.profile.instructionScope"
            :options="instructionScopeOptions"
            @update:model-value="setInstructionScope"
          />
        </PFormItem>

        <PFormItem>
          <template #label>
            <span class="flex items-center gap-1 text-xs font-medium text-foreground">
              {{ t('settings.agents.skills.label') }}
              <InfoHint
                :label="t('settings.agents.skills.label')"
                :text="t('settings.agents.skills.hint')"
              />
            </span>
          </template>

          <PSelect
            :model-value="draft.profile.skillScope"
            :options="skillScopeOptions"
            @update:model-value="setSkillScope"
          />
        </PFormItem>
      </div>

      <PFormItem v-if="draft.profile.skillScope === 'isolated'">
        <PSelect
          multiple
          filterable
          class="w-full"
          :placeholder="t('settings.agents.skills.pick')"
          :options="skillOptions"
          :model-value="draft.profile.skillNames"
          @update:model-value="setSkills"
        />
      </PFormItem>

      <PFormItem :aria-label="t('settings.agents.tools.label')">
        <div class="flex flex-col gap-2">
          <div class="flex min-h-8 items-end gap-1">
            <span class="text-xs font-medium text-foreground">
              {{ t('settings.agents.tools.label') }}
            </span>

            <InfoHint
              :label="t('settings.agents.tools.label')"
              :text="t('settings.agents.tools.hint')"
            />

            <PButton
              variant="ghost"
              :disabled="!writable"
              class="ms-auto"
              @click="setAllTools('inherit')"
            >
              {{ t('settings.agents.tools.selectAll') }}
            </PButton>

            <PButton variant="ghost" :disabled="!writable" @click="setAllTools('off')">
              {{ t('settings.agents.tools.clear') }}
            </PButton>
          </div>

          <div class="divide-y rounded-lg border bg-background-100">
            <div v-for="group in groupedTools" :key="group.group" class="p-1.5">
              <h4 class="py-1 px-1 text-xs text-foreground-secondary">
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
                  :options="modeOptionsFor(tool)"
                  :disabled="isReadOnly(tool)"
                  @update:model-value="setTool(tool.name, $event)"
                />
              </SettingRow>
            </div>

            <SettingRow
              :label="t('settings.agents.tools.allMcp')"
              :description="t('settings.agents.tools.allMcpHint')"
            >
              <PSelect
                size="sm"
                class="w-40"
                :model-value="toolModeOf('mcp__*')"
                :options="modeOptions"
                @update:model-value="setTool('mcp__*', $event)"
              />

              <PButton
                v-if="exactMcpOverrides.length"
                size="sm"
                variant="ghost"
                :disabled="!writable"
                @click="clearMcpOverrides"
              >
                {{ t('settings.agents.tools.clearMcpOverrides') }}
              </PButton>
            </SettingRow>
          </div>

          <p class="text-xs text-foreground-secondary -mbs-1 ps-1">
            {{ t('settings.agents.tools.subagents') }}; {{ t('settings.agents.tools.search') }}
          </p>

          <PAlert
            v-if="toolModeOf('mcp__*') === 'always'"
            variant="warning"
            :text="t('settings.agents.tools.allMcpAlways')"
          />

          <PAlert
            v-if="unknownTools.length && tools.length"
            :text="t('settings.agents.tools.unknown', { names: unknownTools.join(', ') })"
          />
        </div>
      </PFormItem>

      <PAlert v-if="error" variant="error" :text="error" />
    </PForm>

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
        {{ writable ? t('settings.agents.cancel') : t('settings.agents.close') }}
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
