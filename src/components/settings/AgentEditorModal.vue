<script setup lang="ts">
import type {
  Agent,
  AgentDefinition,
  AgentOverride,
  AgentProfile,
  AgentRow,
  StoredAgentOverride,
} from '../../../shared/agents/profile.js'
import type { SkillRow } from '../../../shared/settings/skills.js'
import type { SettingsWorkspace } from '../../../shared/settings/workspaces.js'
import type { ToolGroup, ToolInfo } from '../../../shared/tools/tool-catalog.js'
import { useMessage } from 'pxd/composables/use-message'
import { isNil } from 'pxd/utils/is'
import { computed, shallowRef, watch } from 'vue'
import {
  agentToolModeValues,
  emptyAgentProfile,
  storedAgentOverride,
} from '../../../shared/agents/profile.js'
import {
  chatThinkingLevels,
  isChatEffortLevel,
  modelValueOf,
  parseModelValue,
  sameModel,
} from '../../../shared/chat/chat.js'
import { plain } from '../../../shared/ipc/plain.js'
import {
  isMcpToolPattern,
  toolModeFor,
  toolPatternMatches,
} from '../../../shared/tools/tool-catalog.js'
import { availableModels, chatModelOptions } from '../../composables/chat/catalog.js'
import { useTargetWorkspaceScope } from '../../composables/settings/use-workspace-scope.js'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import { useToolLabel } from '../../composables/use-tool-label.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import InfoHint from '../common/InfoHint.vue'
import SettingRow from './SettingRow.vue'

const setAgentOverride = async (id: string, override: AgentOverride | null) => {
  const next: Record<string, StoredAgentOverride> = { ...appSettings.value.agentOverrides }

  if (override) {
    next[id] = storedAgentOverride(override)
  } else {
    delete next[id]
  }

  await setSetting('agentOverrides', next)
}

const props = defineProps<{
  agent: AgentRow | null
  preset?: AgentRow | null
  workspaces: SettingsWorkspace[]
}>()

const emits = defineEmits<{
  saved: []
  deleted: []
}>()

const open = defineModel<boolean>('open', { required: true })

const { t, te } = useI18n()
const showMessage = useMessage

// Every edit replaces the draft; shallow keeps what PForm clones free of nested proxies
const draft = shallowRef<Agent | null>(null)
const saving = shallowRef(false)

const isNew = computed(() => !props.agent)
const builtin = computed(() => !isNew.value && props.agent?.source === 'builtin')
const writable = computed(() => props.agent?.writable !== false)
const editable = computed(() => writable.value || builtin.value)
const deletable = computed(
  () => props.agent?.source !== 'builtin' && props.agent?.writable === true,
)
const builtinBase = shallowRef<AgentDefinition | null>(null)
const { target, targetOptions, targetWorkspace, workspaceMissing, initScope } =
  useTargetWorkspaceScope(() => props.workspaces, isNew)

const tools = shallowRef<ToolInfo[]>([])
const skills = shallowRef<SkillRow[]>([])

const saveLabel = computed(() => {
  if (builtin.value) {
    return t('settings.agents.saveOverride')
  }

  return isNew.value ? t('settings.agents.create') : t('settings.agents.save')
})

const title = computed(() =>
  isNew.value ? t('settings.agents.addTitle') : t('settings.agents.editTitle'),
)

const blank = (): Agent => ({
  id: crypto.randomUUID(),
  name: t('settings.agents.defaultName'),
  description: '',
  model: null,
  effort: null,
  prompt: '',
  profile: emptyAgentProfile(),
})

const definitionOf = (source: AgentDefinition): AgentDefinition => ({
  description: source.description,
  model: source.model,
  effort: source.effort,
  prompt: source.prompt,
  profile: {
    ...emptyAgentProfile(),
    ...source.profile,
    tools: { ...source.profile.tools },
    skillNames: [...source.profile.skillNames],
  },
})

let toolsRequest = 0
let skillsRequest = 0
let skillsKey = ''

const loadTools = async () => {
  if (!api) {
    return
  }

  const request = (toolsRequest += 1)

  try {
    const rows = await api.tools.list()

    if (request === toolsRequest) {
      tools.value = rows
    }
  } catch {
    // The picker stays empty; the fields the file already holds are untouched
  }
}

const loadSkills = async (key: string) => {
  if (!api) {
    return
  }

  const request = (skillsRequest += 1)

  try {
    const rows = await api.skills.list(props.workspaces)

    if (request === skillsRequest) {
      // A name another folder already claims is one choice, and it is the file that name resolves to
      skills.value = rows.filter((row) => !row.shadowedBy)
    }
  } catch {
    if (request === skillsRequest && skillsKey === key) {
      skillsKey = ''
    }
  }
}

const ensureSkills = () => {
  const key = JSON.stringify(props.workspaces.map((entry) => [entry.id, entry.roots]))

  if (skillsKey === key) {
    return
  }

  skillsKey = key
  void loadSkills(key)
}

const prepare = () => {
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
        effort: source.effort ?? null,
        prompt: source.prompt,
        profile: {
          ...emptyAgentProfile(),
          ...source.profile,
          tools: { ...source.profile.tools },
          skillNames: [...source.profile.skillNames],
        },
      }
    : blank()

  const baseSource = source?.source === 'builtin' ? (source.overridden ?? source) : null

  builtinBase.value = baseSource ? definitionOf(baseSource) : null
  initScope(Boolean(agent), preset?.workspace?.id)

  void loadTools()

  if (draft.value?.profile.skillScope === 'isolated') {
    ensureSkills()
  }
}

watch(
  open,
  (value) => {
    if (value) {
      prepare()
    }
  },
  { immediate: true },
)

// A fork can replace the source while the modal is already open; the draft has to follow it
watch(
  () => [props.agent, props.preset] as const,
  () => {
    if (open.value) {
      prepare()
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

const sameStringList = (left: string[], right: string[]) => {
  if (left.length !== right.length) {
    return false
  }

  const a = [...left].sort()
  const b = [...right].sort()

  return a.every((entry, index) => entry === b[index])
}

const sameToolModes = (left: AgentProfile['tools'], right: AgentProfile['tools']) => {
  const keys = Object.keys(left)

  return keys.length === Object.keys(right).length && keys.every((key) => left[key] === right[key])
}

/** Only fields that differ from the built-in definition are stored, so the rest follow app updates. */
const buildOverride = (current: Agent, base: AgentDefinition): AgentOverride => {
  const override: AgentOverride = {}

  if (current.description !== base.description) {
    override.description = current.description
  }

  if (modelValueOf(current.model) !== modelValueOf(base.model)) {
    override.model = current.model
  }

  if ((current.effort ?? '') !== (base.effort ?? '')) {
    override.effort = current.effort
  }

  if (current.prompt !== base.prompt) {
    override.prompt = current.prompt
  }

  const profile: Partial<AgentProfile> = {}

  if (!sameToolModes(current.profile.tools, base.profile.tools)) {
    profile.tools = { ...current.profile.tools }
  }

  if (current.profile.skillScope !== base.profile.skillScope) {
    profile.skillScope = current.profile.skillScope
  }

  if (!sameStringList(current.profile.skillNames, base.profile.skillNames)) {
    profile.skillNames = [...current.profile.skillNames]
  }

  if (current.profile.instructionScope !== base.profile.instructionScope) {
    profile.instructionScope = current.profile.instructionScope
  }

  if (Object.keys(profile).length) {
    override.profile = profile
  }

  return override
}

/** Whether the draft differs from what the built-in row currently resolves to. */
const overridePending = computed(() => {
  const agent = props.agent
  const current = draft.value

  if (!agent || agent.source !== 'builtin' || !current) {
    return false
  }

  return Object.keys(buildOverride(current, definitionOf(agent))).length > 0
})

const canResetOverride = computed(() => {
  const base = builtinBase.value
  const current = draft.value

  return Boolean(
    builtin.value && base && current && Object.keys(buildOverride(current, base)).length > 0,
  )
})

const resetOverride = () => {
  const base = builtinBase.value
  const current = draft.value

  if (!base || !current) {
    return
  }

  draft.value = {
    ...current,
    ...base,
    profile: {
      ...emptyAgentProfile(),
      ...base.profile,
      tools: { ...base.profile.tools },
      skillNames: [...base.profile.skillNames],
    },
  }
}

const commit = async () => {
  const current = draft.value

  if (!current || !api) {
    return
  }

  saving.value = true

  try {
    const agent = props.agent

    if (agent && agent.source === 'builtin') {
      const base = builtinBase.value ?? definitionOf(agent.overridden ?? agent)
      const override = buildOverride(current, base)

      await setAgentOverride(agent.id, Object.keys(override).length ? override : null)
      emits('saved')
      open.value = false
      return
    }

    const payload = { ...current, name: current.name.trim() || t('settings.agents.defaultName') }

    if (agent) {
      await api.agents.save(agent.path, payload)
    } else {
      await api.agents.create(payload, targetWorkspace.value)
    }

    emits('saved')
    open.value = false
  } catch (cause) {
    showMessage(errorText(cause), { variant: 'error' })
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

  try {
    await api.agents.delete(agent.path)
    emits('deleted')
    open.value = false
  } catch (cause) {
    showMessage(errorText(cause), { variant: 'error' })
  } finally {
    saving.value = false
  }
}

const modelOptions = computed(() => {
  const options = [...chatModelOptions.value]
  const model = draft.value?.model
  const value = modelValueOf(model)

  // A model this machine no longer has stays listed, so the file's choice is visible and survives a
  // save instead of silently showing as empty
  if (model && value && !availableModels.value.some((entry) => sameModel(entry, model))) {
    options.push({
      value,
      label: t('settings.agents.model.unavailable', { model: value }),
    })
  }

  return options
})

const draftModelValue = computed(() => modelValueOf(draft.value?.model) || null)

const setModel = (value: unknown) => {
  update({ model: typeof value === 'string' ? parseModelValue(value) : null })
}

const effortOptions = computed(() => {
  const model = draft.value?.model
    ? availableModels.value.find((entry) => sameModel(entry, draft.value!.model!))
    : undefined
  const levels = model && model.thinkingLevels.length ? model.thinkingLevels : chatThinkingLevels
  const labels = model?.thinkingLevelLabels ?? {}

  return levels.map((level) => ({
    value: level,
    label: labels[level] ?? level.charAt(0).toUpperCase() + level.slice(1),
  }))
})

const draftEffortValue = computed(() => draft.value?.effort ?? null)

const setEffort = (value: unknown) => {
  if (value === '' || value === null) {
    update({ effort: null })
    return
  }

  if (isChatEffortLevel(value)) {
    update({ effort: value })
  }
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
  const scope = value === 'isolated' ? 'isolated' : 'inherit'

  updateProfile({ skillScope: scope })

  if (scope === 'isolated') {
    ensureSkills()
  }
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
    <PForm v-if="draft" :model="draft" class="space-y-4 -me-1.5">
      <div class="grid gap-2 sm:grid-cols-2">
        <PFormItem label-class="text-xs font-medium">
          <template #label>
            <span class="flex items-center gap-1">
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
            :disabled="!writable"
            :placeholder="t('settings.agents.name.placeholder')"
            @update:model-value="setText('name', $event)"
          />
        </PFormItem>

        <PFormItem v-if="isNew" label-class="text-xs font-medium">
          <template #label>
            <span class="flex items-center gap-1">
              {{ t('settings.agents.target.label') }}
              <InfoHint
                :label="t('settings.agents.target.label')"
                :text="t('settings.agents.target.hint')"
              />
            </span>
          </template>

          <PSelect v-model="target" filterable class="w-full" :options="targetOptions" />
        </PFormItem>
      </div>

      <PAlert v-if="workspaceMissing" :text="t('settings.agents.target.workspaceMissing')" />

      <div class="grid gap-2 sm:grid-cols-2">
        <PFormItem label-class="text-xs font-medium">
          <template #label>
            <span class="flex items-center gap-1">
              {{ t('settings.agents.model.label') }}
              <InfoHint
                :label="t('settings.agents.model.label')"
                :text="t('settings.agents.model.hint')"
              />
            </span>
          </template>

          <PSelect
            filterable
            clearable
            class="w-full"
            :model-value="draftModelValue"
            :options="modelOptions"
            :placeholder="t('settings.agents.model.placeholder')"
            :disabled="!editable"
            @update:model-value="setModel"
          />
        </PFormItem>

        <PFormItem label-class="text-xs font-medium">
          <template #label>
            <span class="flex items-center gap-1">
              {{ t('settings.agents.effort.label') }}
              <InfoHint
                :label="t('settings.agents.effort.label')"
                :text="t('settings.agents.effort.hint')"
              />
            </span>
          </template>

          <PSelect
            clearable
            class="w-full"
            :model-value="draftEffortValue"
            :options="effortOptions"
            :placeholder="t('settings.agents.effort.inherit')"
            :disabled="!editable"
            @update:model-value="setEffort"
          />
        </PFormItem>
      </div>

      <PFormItem label-class="text-xs font-medium">
        <template #label>
          <span class="flex items-center gap-1">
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
          :disabled="!editable"
          :placeholder="t('settings.agents.description.placeholder')"
          @update:model-value="setText('description', $event)"
        />
      </PFormItem>

      <PFormItem label-class="text-xs font-medium">
        <template #label>
          <span class="flex items-center gap-1">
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
          :disabled="!editable"
          trim-overflow
          :placeholder="t('settings.agents.prompt.placeholder')"
          @update:model-value="setText('prompt', $event)"
        />
      </PFormItem>

      <div class="grid gap-2 sm:grid-cols-2">
        <PFormItem label-class="text-xs font-medium">
          <template #label>
            <span class="flex items-center gap-1">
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
            :disabled="!editable"
            @update:model-value="setInstructionScope"
          />
        </PFormItem>

        <PFormItem label-class="text-xs font-medium">
          <template #label>
            <span class="flex items-center gap-1">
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
            :disabled="!editable"
            @update:model-value="setSkillScope"
          />
        </PFormItem>
      </div>

      <PFormItem v-if="draft.profile.skillScope === 'isolated'" class="-mbs-1">
        <PSelect
          multiple
          filterable
          class="w-full"
          :disabled="!editable"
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
              :disabled="!editable"
              class="ms-auto"
              @click="setAllTools('inherit')"
            >
              {{ t('settings.agents.tools.enableAll') }}
            </PButton>

            <PButton variant="ghost" :disabled="!editable" @click="setAllTools('off')">
              {{ t('settings.agents.tools.disableAll') }}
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
                  class="w-40"
                  :model-value="shownModeOf(tool)"
                  :options="modeOptionsFor(tool)"
                  :disabled="isReadOnly(tool) || !editable"
                  @update:model-value="setTool(tool.name, $event)"
                />
              </SettingRow>
            </div>

            <SettingRow
              :label="t('settings.agents.tools.allMcp')"
              :description="t('settings.agents.tools.allMcpHint')"
            >
              <PSelect
                class="w-40"
                :model-value="toolModeOf('mcp__*')"
                :options="modeOptions"
                :disabled="!editable"
                @update:model-value="setTool('mcp__*', $event)"
              />

              <PButton
                v-if="exactMcpOverrides.length"
                variant="ghost"
                :disabled="!editable"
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
    </PForm>

    <template #footer>
      <PButton
        v-if="deletable"
        variant="ghost"
        class="text-red-900"
        :title="t('settings.agents.removeHint')"
        :disabled="saving"
        @click="remove"
      >
        {{ t('settings.agents.remove') }}
      </PButton>

      <PButton class="me-auto" :disabled="saving" @click="open = false">
        {{ editable ? t('settings.agents.cancel') : t('settings.agents.close') }}
      </PButton>

      <PButton v-if="canResetOverride" variant="ghost" :disabled="saving" @click="resetOverride">
        {{ t('settings.agents.resetOverride') }}
      </PButton>

      <PButton
        v-if="editable"
        variant="primary"
        :loading="saving"
        :disabled="workspaceMissing || (builtin && !overridePending)"
        @click="commit"
      >
        {{ saveLabel }}
      </PButton>
    </template>
  </PModal>
</template>
