<script setup lang="ts">
import type { AgentRow } from '../../../shared/agents/profile.js'
import type { ChatEffortLevel, ChatModelRef } from '../../../shared/chat/chat.js'
import type { SettingsWorkspace } from '../../../shared/settings/workspaces.js'
import type {
  Squad,
  SquadMemberOverride,
  SquadModelDefaults,
  SquadOverride,
  SquadRow,
  StoredSquadOverride,
} from '../../../shared/squads/squad.js'
import { useMessage } from 'pxd/composables/use-message'
import { computed, shallowRef, watch } from 'vue'
import ITablerPencil from '~icons/tabler/pencil'
import ITablerTrash from '~icons/tabler/trash'
import {
  chatThinkingLevels,
  isChatEffortLevel,
  modelValueOf,
  parseModelValue,
  sameModel,
} from '../../../shared/chat/chat.js'
import { plain } from '../../../shared/ipc/plain.js'
import {
  clampSquadMaxWakeups,
  defaultSquadMaxWakeups,
  squadDelegateMembers,
  squadMaxWakeupsBounds,
  storedSquadOverride,
} from '../../../shared/squads/squad.js'
import { delegateName } from '../../../shared/tools/delegate.js'
import { useAgentCopy } from '../../composables/agents/use-agent-copy.js'
import { useAgents } from '../../composables/agents/use-agents.js'
import { availableModels, chatModelOptions } from '../../composables/chat/catalog.js'
import { isBuiltinAgentEnabled } from '../../composables/settings/builtin-resource-toggles.js'
import { useTargetWorkspaceScope } from '../../composables/settings/use-workspace-scope.js'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import InfoHint from '../common/InfoHint.vue'
import SettingRow from './SettingRow.vue'

const setSquadOverride = async (id: string, override: SquadOverride | null) => {
  const next: Record<string, StoredSquadOverride> = { ...appSettings.value.squadOverrides }

  if (override) {
    next[id] = storedSquadOverride(override)
  } else {
    delete next[id]
  }

  await setSetting('squadOverrides', next)
}

const props = defineProps<{
  squad: SquadRow | null
  preset?: SquadRow | null
  workspaces: SettingsWorkspace[]
}>()

const emits = defineEmits<{
  saved: [row: SquadRow]
  deleted: []
}>()

const open = defineModel<boolean>('open', { required: true })

const { t } = useI18n()
const showMessage = useMessage
const { nameOf: agentNameOf, descriptionOf: agentDescriptionOf } = useAgentCopy()

const isNew = computed(() => !props.squad)
const builtin = computed(() => !isNew.value && props.squad?.source === 'builtin')
const writable = computed(() => props.squad?.writable !== false)
const editable = computed(() => writable.value || builtin.value)
const deletable = computed(
  () => props.squad?.source !== 'builtin' && props.squad?.writable === true,
)
const builtinBase = shallowRef<SquadModelDefaults | null>(null)
const { target, targetOptions, targetWorkspace, workspaceMissing, initScope } =
  useTargetWorkspaceScope(() => props.workspaces, isNew)

const draft = shallowRef<Squad | null>(null)
const saving = shallowRef(false)
const memberToAdd = shallowRef('')
const editingRoleId = shallowRef<string | null>(null)

const effectiveWorkspaces = computed<SettingsWorkspace[]>(() => {
  if (isNew.value) {
    return targetWorkspace.value ? [targetWorkspace.value] : []
  }

  const targetId = props.squad?.workspace?.id
  const match = targetId ? props.workspaces.find((entry) => entry.id === targetId) : undefined

  return match ? [match] : []
})

const { rows: agentRows, loading: agentsLoading } = useAgents(effectiveWorkspaces, open)
const validAgents = computed<AgentRow[]>(() =>
  agentRows.value.filter((row) => !row.error && !row.shadowedBy),
)
const activeAgents = computed<AgentRow[]>(() => validAgents.value.filter(isBuiltinAgentEnabled))
const selectedLeader = computed(() => {
  const leaderId = draft.value?.leaderId

  return leaderId ? (validAgents.value.find((row) => row.id === leaderId) ?? null) : null
})
const leaderDelegateDisabled = computed(
  () => selectedLeader.value?.profile.tools[delegateName] === 'off',
)
const title = computed(() => {
  if (isNew.value) {
    return t('settings.squads.addTitle')
  }

  return editable.value ? t('settings.squads.editTitle') : t('settings.squads.viewTitle')
})

const saveLabel = computed(() => {
  if (builtin.value) {
    return t('settings.agents.saveOverride')
  }

  return isNew.value ? t('settings.agents.create') : t('settings.agents.save')
})

const agentOption = (row: AgentRow) => ({
  value: row.id,
  label: agentNameOf(row),
  description: agentDescriptionOf(row),
})

const leaderOptions = computed(() => {
  const memberIds = new Set((draft.value?.members ?? []).map((member) => member.agentId))
  const members = validAgents.value.filter((row) => memberIds.has(row.id))
  const leaderId = draft.value?.leaderId ?? null
  const others = activeAgents.value.filter((row) => !memberIds.has(row.id))
  const disabledLeader =
    leaderId && !others.some((row) => row.id === leaderId)
      ? validAgents.value.find((row) => row.id === leaderId)
      : undefined

  if (disabledLeader && !memberIds.has(disabledLeader.id)) {
    others.unshift(disabledLeader)
  }

  return [
    { value: '', label: t('settings.squads.leader.default') },
    ...(members.length
      ? [
          {
            type: 'group' as const,
            label: t('settings.squads.members.label'),
            options: members.map(agentOption),
          },
        ]
      : []),
    ...(others.length
      ? [
          {
            type: 'group' as const,
            label: t('settings.squads.leader.others'),
            options: others.map(agentOption),
          },
        ]
      : []),
  ]
})

const addableAgents = computed(() => {
  const chosen = new Set((draft.value?.members ?? []).map((member) => member.agentId))
  const leaderId = draft.value?.leaderId ?? null

  return activeAgents.value
    .filter((row) => !chosen.has(row.id) && row.id !== leaderId)
    .map(agentOption)
})

const agentOf = (agentId: string) => validAgents.value.find((row) => row.id === agentId) ?? null

const agentLabelOf = (agentId: string) => {
  const found = agentOf(agentId)

  return found ? agentNameOf(found) : agentId
}

const agentDefaultRoleOf = (agentId: string) => {
  const found = agentOf(agentId)

  return found ? agentDescriptionOf(found) : ''
}

const displayedLeaderModel = computed<ChatModelRef | null>(() => {
  const current = draft.value

  if (!current) {
    return null
  }

  return current.leaderModel !== undefined
    ? current.leaderModel
    : (selectedLeader.value?.model ?? null)
})

const displayedLeaderEffort = computed<ChatEffortLevel | null>(() => {
  const current = draft.value

  if (!current) {
    return null
  }

  return current.leaderEffort !== undefined
    ? current.leaderEffort
    : (selectedLeader.value?.effort ?? null)
})

const displayedMemberModel = (member: Squad['members'][number]): ChatModelRef | null =>
  member.model !== undefined ? member.model : (agentOf(member.agentId)?.model ?? null)

const displayedMemberEffort = (member: Squad['members'][number]): ChatEffortLevel | null =>
  member.effort !== undefined ? member.effort : (agentOf(member.agentId)?.effort ?? null)

const modelOptionsFor = (displayedModel: ChatModelRef | null) => {
  const options = [...chatModelOptions.value]
  const value = modelValueOf(displayedModel)

  if (
    displayedModel &&
    value &&
    !availableModels.value.some((entry) => sameModel(entry, displayedModel))
  ) {
    options.push({
      value,
      label: t('settings.agents.model.unavailable', { model: value }),
    })
  }

  return options
}

const effortOptionsFor = (displayedModel: ChatModelRef | null) => {
  const model = displayedModel
    ? availableModels.value.find((entry) => sameModel(entry, displayedModel))
    : undefined
  const levels = model && model.thinkingLevels.length ? model.thinkingLevels : chatThinkingLevels
  const labels = model?.thinkingLevelLabels ?? {}

  return levels.map((level) => ({
    value: level,
    label: labels[level] ?? level.charAt(0).toUpperCase() + level.slice(1),
  }))
}

const sameOptModel = (
  left: ChatModelRef | null | undefined,
  right: ChatModelRef | null | undefined,
) => {
  if (left === undefined || right === undefined) {
    return left === right
  }

  return modelValueOf(left) === modelValueOf(right)
}

const resolveModelOverride = (
  picked: ChatModelRef | null,
  agentDefault: ChatModelRef | null,
): ChatModelRef | null | undefined =>
  modelValueOf(picked) === modelValueOf(agentDefault) ? undefined : picked

const resolveEffortOverride = (
  picked: ChatEffortLevel | null,
  agentDefault: ChatEffortLevel | null,
): ChatEffortLevel | null | undefined =>
  (picked ?? null) === (agentDefault ?? null) ? undefined : picked

const defaultsOf = (squad: Squad): SquadModelDefaults => ({
  leaderModel: squad.leaderModel,
  leaderEffort: squad.leaderEffort,
  members: Object.fromEntries(
    squad.members.map((member) => [member.agentId, { model: member.model, effort: member.effort }]),
  ),
})

const buildOverride = (current: Squad, base: SquadModelDefaults): SquadOverride => {
  const override: SquadOverride = {}

  if (!sameOptModel(current.leaderModel, base.leaderModel)) {
    override.leaderModel = current.leaderModel
  }

  if (current.leaderEffort !== base.leaderEffort) {
    override.leaderEffort = current.leaderEffort
  }

  const members: Record<string, SquadMemberOverride> = {}

  for (const member of current.members) {
    const memberBase = base.members[member.agentId] ?? {}
    const patch: SquadMemberOverride = {}

    if (!sameOptModel(member.model, memberBase.model)) {
      patch.model = member.model
    }

    if (member.effort !== memberBase.effort) {
      patch.effort = member.effort
    }

    if (Object.keys(patch).length) {
      members[member.agentId] = patch
    }
  }

  if (Object.keys(members).length) {
    override.members = members
  }

  return override
}

const overridePending = computed(() => {
  const squad = props.squad
  const current = draft.value

  if (!squad || squad.source !== 'builtin' || !current) {
    return false
  }

  return Object.keys(buildOverride(current, defaultsOf(squad))).length > 0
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
    ...(base.leaderModel !== undefined
      ? { leaderModel: base.leaderModel }
      : { leaderModel: undefined }),
    ...(base.leaderEffort !== undefined
      ? { leaderEffort: base.leaderEffort }
      : { leaderEffort: undefined }),
    members: current.members.map((member) => {
      const memberBase = base.members[member.agentId] ?? {}

      return {
        agentId: member.agentId,
        role: member.role,
        ...(memberBase.model !== undefined ? { model: memberBase.model } : {}),
        ...(memberBase.effort !== undefined ? { effort: memberBase.effort } : {}),
      }
    }),
  }
}

const blank = (): Squad => ({
  id: crypto.randomUUID(),
  name: '',
  description: '',
  leaderId: null,
  members: [],
  peerCommunication: true,
  maxWakeups: defaultSquadMaxWakeups,
  prompt: '',
})

const prepare = () => {
  const squad = props.squad
  const preset = props.preset
  const source = plain(squad ?? preset)
  const leaderId = source?.leaderId ?? null

  draft.value = source
    ? {
        id: squad ? squad.id : crypto.randomUUID(),
        name: source.name,
        description: source.description,
        leaderId,
        ...(source.leaderModel !== undefined ? { leaderModel: source.leaderModel } : {}),
        ...(source.leaderEffort !== undefined ? { leaderEffort: source.leaderEffort } : {}),
        members: squadDelegateMembers({ leaderId, members: source.members }).map((member) => ({
          ...member,
        })),
        peerCommunication: source.peerCommunication ?? true,
        maxWakeups: source.maxWakeups ?? defaultSquadMaxWakeups,
        prompt: source.prompt,
      }
    : blank()

  if (squad && squad.source === 'builtin') {
    builtinBase.value = plain(squad.overridden ?? defaultsOf(squad))
  } else {
    builtinBase.value = null
  }

  initScope(Boolean(squad), preset?.workspace?.id)

  memberToAdd.value = ''
  editingRoleId.value = null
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

watch(
  () => [props.squad, props.preset] as const,
  () => {
    if (open.value) {
      prepare()
    }
  },
)

const update = (patch: Partial<Squad>) => {
  if (draft.value) {
    draft.value = { ...draft.value, ...patch }
  }
}

const setText = (field: 'name' | 'description' | 'prompt', value: unknown) => {
  if (typeof value === 'string') {
    update({ [field]: value })
  }
}

const setLeader = (value: unknown) => {
  const current = draft.value

  if (!current) {
    return
  }

  const leaderId = typeof value === 'string' && value ? value : null

  update({
    leaderId,
    members: leaderId
      ? current.members.filter((member) => member.agentId !== leaderId)
      : current.members,
  })

  if (leaderId && editingRoleId.value === leaderId) {
    editingRoleId.value = null
  }
}

const setLeaderModel = (value: unknown) => {
  const picked = typeof value === 'string' ? parseModelValue(value) : null
  const leaderModel = resolveModelOverride(picked, selectedLeader.value?.model ?? null)

  update({ leaderModel })
}

const setLeaderEffort = (value: unknown) => {
  let picked: ChatEffortLevel | null

  if (value === '' || value === null) {
    picked = null
  } else if (isChatEffortLevel(value)) {
    picked = value
  } else {
    return
  }

  const leaderEffort = resolveEffortOverride(picked, selectedLeader.value?.effort ?? null)
  update({ leaderEffort })
}

const setMemberModel = (index: number, value: unknown) => {
  const current = draft.value

  if (!current) {
    return
  }

  const target = current.members[index]

  if (!target) {
    return
  }

  const picked = typeof value === 'string' ? parseModelValue(value) : null
  const model = resolveModelOverride(picked, agentOf(target.agentId)?.model ?? null)
  const next = current.members.map((member, idx) => {
    if (idx !== index) {
      return member
    }

    const updated = { ...member }

    if (model === undefined) {
      delete updated.model
    } else {
      updated.model = model
    }

    return updated
  })
  update({ members: next })
}

const setMemberEffort = (index: number, value: unknown) => {
  const current = draft.value

  if (!current) {
    return
  }

  const target = current.members[index]

  if (!target) {
    return
  }

  let picked: ChatEffortLevel | null

  if (value === '' || value === null) {
    picked = null
  } else if (isChatEffortLevel(value)) {
    picked = value
  } else {
    return
  }

  const effort = resolveEffortOverride(picked, agentOf(target.agentId)?.effort ?? null)
  const next = current.members.map((member, idx) => {
    if (idx !== index) {
      return member
    }

    const updated = { ...member }

    if (effort === undefined) {
      delete updated.effort
    } else {
      updated.effort = effort
    }

    return updated
  })
  update({ members: next })
}

const setPeerCommunication = (value: unknown) => {
  update({ peerCommunication: Boolean(value) })
}

const setMaxWakeups = (value: unknown) => {
  const parsed = typeof value === 'number' ? value : Number(value)
  update({ maxWakeups: clampSquadMaxWakeups(parsed) })
}

watch([target, validAgents], () => {
  const current = draft.value

  if (!isNew.value || agentsLoading.value || !current) {
    return
  }

  const allowedIds = new Set(validAgents.value.map((row) => row.id))
  const nextLeaderId =
    current.leaderId && allowedIds.has(current.leaderId) ? current.leaderId : null
  const nextMembers = current.members.filter((member) => allowedIds.has(member.agentId))

  if (nextLeaderId !== current.leaderId || nextMembers.length !== current.members.length) {
    update({ leaderId: nextLeaderId, members: nextMembers })
  }
})

watch(memberToAdd, (id) => {
  const current = draft.value

  if (!current || !id) {
    return
  }

  if (!current.members.some((member) => member.agentId === id)) {
    update({
      members: [...current.members, { agentId: id, role: '' }],
    })
    editingRoleId.value = null
  }

  memberToAdd.value = ''
})

const updateMemberRole = (index: number, role: unknown) => {
  const current = draft.value

  if (!current || typeof role !== 'string') {
    return
  }

  const next = current.members.map((member, idx) => (idx === index ? { ...member, role } : member))
  update({ members: next })
}

const toggleEditRole = (agentId: string) => {
  editingRoleId.value = editingRoleId.value === agentId ? null : agentId
}

const removeMember = (index: number) => {
  const current = draft.value

  if (!current) {
    return
  }

  const removed = current.members[index]

  if (removed && editingRoleId.value === removed.agentId) {
    editingRoleId.value = null
  }

  update({ members: current.members.filter((_member, idx) => idx !== index) })
}

const commit = async () => {
  const current = draft.value

  if (!current || !api) {
    return
  }

  saving.value = true

  try {
    const squad = props.squad

    if (squad && squad.source === 'builtin') {
      const base =
        builtinBase.value ??
        defaultsOf(
          squad.overridden
            ? {
                ...squad,
                leaderModel: squad.overridden.leaderModel,
                leaderEffort: squad.overridden.leaderEffort,
                members: squad.members.map((member) => ({
                  ...member,
                  ...(squad.overridden?.members[member.agentId] ?? { model: null, effort: null }),
                })),
              }
            : squad,
        )
      const override = buildOverride(current, base)

      await setSquadOverride(squad.id, Object.keys(override).length ? override : null)
      emits('saved', squad)
      open.value = false
      return
    }

    const payload = {
      ...current,
      name: current.name.trim() || t('settings.squads.defaultName'),
    }
    const row = squad
      ? await api.squads.save(squad.path, payload)
      : await api.squads.create(payload, targetWorkspace.value)

    emits('saved', row)
    open.value = false
  } catch (cause) {
    showMessage(errorText(cause), { variant: 'error' })
  } finally {
    saving.value = false
  }
}

const remove = async () => {
  const squad = props.squad

  if (!squad || !deletable.value || !api) {
    return
  }

  saving.value = true

  try {
    await api.squads.delete(squad.path)
    emits('deleted')
    open.value = false
  } catch (cause) {
    showMessage(errorText(cause), { variant: 'error' })
  } finally {
    saving.value = false
  }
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
    <PForm v-if="draft" :model="draft" :disabled="!editable" class="space-y-4 -me-1.5">
      <PAlert v-if="builtin" size="sm" :text="t('settings.squads.overrides.notice')" />

      <div :class="isNew ? 'grid gap-3 sm:grid-cols-2' : ''">
        <PFormItem :label="t('settings.squads.name.label')" label-class="text-xs font-medium">
          <PInput
            :disabled="!writable"
            :model-value="draft.name"
            :max-length="120"
            :placeholder="t('settings.squads.name.placeholder')"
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

      <PAlert v-if="workspaceMissing" :text="t('settings.squads.target.workspaceMissing')" />

      <div class="grid gap-3 sm:grid-cols-2">
        <PFormItem label-class="text-xs font-medium">
          <template #label>
            <span class="flex items-center gap-1">
              {{ t('settings.squads.members.label') }}
              <InfoHint
                :label="t('settings.squads.members.label')"
                :text="t('settings.squads.members.hint')"
              />
            </span>
          </template>

          <PSelect
            v-model="memberToAdd"
            filterable
            class="w-full"
            :disabled="!writable"
            :options="addableAgents"
            content-class="w-(--popover-trigger-width)"
            :placeholder="t('settings.squads.members.addPlaceholder')"
          />
        </PFormItem>

        <PFormItem label-class="text-xs font-medium">
          <template #label>
            <span class="flex items-center gap-1">
              {{ t('settings.squads.leader.label') }}
              <InfoHint
                :label="t('settings.squads.leader.label')"
                :text="t('settings.squads.leader.hint')"
              />
            </span>
          </template>

          <PSelect
            class="w-full"
            :disabled="!writable"
            :model-value="draft.leaderId ?? ''"
            :options="leaderOptions"
            content-class="w-(--popover-trigger-width)"
            @update:model-value="setLeader"
          />
        </PFormItem>
      </div>

      <PAlert
        v-if="leaderDelegateDisabled && selectedLeader"
        size="sm"
        variant="warning"
        :text="t('settings.squads.leader.delegateDisabled', { name: agentNameOf(selectedLeader) })"
      />

      <div class="divide-y rounded-lg border bg-background-100">
        <SettingRow
          :label="
            selectedLeader ? agentNameOf(selectedLeader) : t('settings.squads.leader.default')
          "
          :label-suffix="draft.leaderId ? `@${draft.leaderId}` : undefined"
          :description="
            selectedLeader ? agentDescriptionOf(selectedLeader) : t('chat.agent.defaultHint')
          "
        >
          <template #badge>
            <PTag variant="blue-subtle">
              {{ t('settings.squads.leader.badge') }}
            </PTag>
          </template>

          <template #note>
            <div class="mbs-2 grid gap-2 sm:grid-cols-2">
              <PSelect
                size="sm"
                filterable
                clearable
                class="w-full"
                :disabled="!editable"
                :model-value="modelValueOf(displayedLeaderModel) || null"
                :options="modelOptionsFor(displayedLeaderModel)"
                :placeholder="t('settings.agents.model.placeholder')"
                content-class="w-(--popover-trigger-width)"
                :aria-label="t('settings.squads.model.label')"
                @update:model-value="setLeaderModel"
              />
              <PSelect
                size="sm"
                clearable
                class="w-full"
                :disabled="!editable"
                :model-value="displayedLeaderEffort ?? null"
                :options="effortOptionsFor(displayedLeaderModel)"
                :placeholder="t('settings.squads.effort.placeholder')"
                content-class="w-(--popover-trigger-width)"
                :aria-label="t('settings.squads.effort.label')"
                @update:model-value="setLeaderEffort"
              />
            </div>
          </template>
        </SettingRow>

        <SettingRow
          v-for="(member, index) in draft.members"
          :key="member.agentId"
          :label="agentLabelOf(member.agentId)"
          :label-suffix="`@${member.agentId}`"
          :description="member.role.trim() || agentDefaultRoleOf(member.agentId) || undefined"
        >
          <template #badge>
            <PTag v-if="member.role.trim()" variant="gray-subtle">
              {{ t('settings.squads.members.customRole') }}
            </PTag>
          </template>

          <template v-if="writable" #default>
            <PButton
              icon-only
              size="xs"
              :variant="editingRoleId === member.agentId ? 'default' : 'ghost'"
              :title="t('settings.squads.members.editRole')"
              :aria-label="t('settings.squads.members.editRole')"
              @click="toggleEditRole(member.agentId)"
            >
              <ITablerPencil />
            </PButton>
            <PButton
              icon-only
              size="xs"
              variant="ghost"
              class="text-red-900"
              :aria-label="t('settings.squads.members.remove')"
              @click="removeMember(index)"
            >
              <ITablerTrash />
            </PButton>
          </template>

          <template #note>
            <div class="mbs-2 grid gap-2 sm:grid-cols-2">
              <PSelect
                size="sm"
                filterable
                clearable
                class="w-full"
                :disabled="!editable"
                :model-value="modelValueOf(displayedMemberModel(member)) || null"
                :options="modelOptionsFor(displayedMemberModel(member))"
                :placeholder="t('settings.agents.model.placeholder')"
                content-class="w-(--popover-trigger-width)"
                :aria-label="t('settings.squads.model.label')"
                @update:model-value="setMemberModel(index, $event)"
              />
              <PSelect
                size="sm"
                clearable
                class="w-full"
                :disabled="!editable"
                :model-value="displayedMemberEffort(member) ?? null"
                :options="effortOptionsFor(displayedMemberModel(member))"
                :placeholder="t('settings.squads.effort.placeholder')"
                content-class="w-(--popover-trigger-width)"
                :aria-label="t('settings.squads.effort.label')"
                @update:model-value="setMemberEffort(index, $event)"
              />
            </div>

            <div v-if="writable && editingRoleId === member.agentId" class="mbs-2">
              <PInput
                clearable
                class="w-full"
                :model-value="member.role"
                :placeholder="t('settings.squads.members.rolePlaceholder')"
                @update:model-value="updateMemberRole(index, $event)"
                @keydown.enter.prevent="editingRoleId = null"
              >
                <template #prefix>{{ t('settings.squads.members.rolePrefix') }}</template>
              </PInput>
            </div>
          </template>
        </SettingRow>
      </div>

      <PFormItem :label="t('settings.squads.description.label')" label-class="text-xs font-medium">
        <PInput
          :disabled="!writable"
          :model-value="draft.description"
          :max-length="500"
          :placeholder="t('settings.squads.description.placeholder')"
          @update:model-value="setText('description', $event)"
        />
      </PFormItem>

      <PFormItem
        :label="t('settings.squads.prompt.label')"
        :description="t('settings.squads.prompt.hint')"
        label-class="text-xs font-medium"
      >
        <PTextarea
          :disabled="!writable"
          :model-value="draft.prompt"
          :rows="5"
          :max-length="20000"
          trim-overflow
          :placeholder="t('settings.squads.prompt.placeholder')"
          @update:model-value="setText('prompt', $event)"
        />
      </PFormItem>

      <div class="divide-y rounded-lg border bg-background-100">
        <SettingRow
          :label="t('settings.squads.peerCommunication.label')"
          :description="t('settings.squads.peerCommunication.hint')"
        >
          <PSwitch
            :disabled="!writable"
            :model-value="draft.peerCommunication"
            @update:model-value="setPeerCommunication"
          />
        </SettingRow>

        <SettingRow
          :label="t('settings.squads.maxWakeups.label')"
          :description="t('settings.squads.maxWakeups.hint')"
        >
          <PInputNumber
            class="w-24"
            input-mode="numeric"
            :disabled="!writable"
            :model-value="draft.maxWakeups"
            :min="squadMaxWakeupsBounds.min"
            :max="squadMaxWakeupsBounds.max"
            @update:model-value="setMaxWakeups"
          />
        </SettingRow>
      </div>
    </PForm>

    <template #footer>
      <PPopconfirm
        v-if="deletable"
        class="me-auto"
        :heading="t('settings.squads.removeTitle')"
        :description="
          t('settings.squads.removeDescription', {
            name: draft?.name.trim() || t('settings.squads.defaultName'),
          })
        "
        :confirm-text="t('settings.agents.removeConfirm')"
        :cancel-text="t('settings.agents.cancel')"
        confirm-variant="error"
        position="top-start"
        @confirm="remove"
      >
        <PButton
          variant="ghost"
          class="text-red-900"
          :disabled="saving"
          :data-agent-confirm="t('settings.squads.removeTitle')"
        >
          {{ t('settings.agents.remove') }}
        </PButton>
      </PPopconfirm>

      <PButton
        v-else-if="canResetOverride"
        variant="ghost"
        class="me-auto"
        :disabled="saving"
        @click="resetOverride"
      >
        {{ t('settings.agents.resetOverride') }}
      </PButton>

      <div class="ms-auto flex items-center gap-2">
        <PButton :disabled="saving" @click="open = false">
          {{ editable ? t('settings.agents.cancel') : t('settings.agents.close') }}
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
      </div>
    </template>
  </PModal>
</template>
