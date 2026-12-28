<script setup lang="ts">
import type { AgentRow } from '../../../shared/agents/profile.js'
import type { SettingsWorkspace } from '../../../shared/settings/workspaces.js'
import type { Squad, SquadRow } from '../../../shared/squads/squad.js'
import { useMessage } from 'pxd/composables/use-message'
import { computed, shallowRef, watch } from 'vue'
import ITablerPencil from '~icons/tabler/pencil'
import ITablerTrash from '~icons/tabler/trash'
import { plain } from '../../../shared/ipc/plain.js'
import {
  clampSquadMaxWakeups,
  defaultSquadMaxWakeups,
  squadDelegateMembers,
  squadMaxWakeupsBounds,
} from '../../../shared/squads/squad.js'
import { delegateName } from '../../../shared/tools/delegate.js'
import { useAgentCopy } from '../../composables/agents/use-agent-copy.js'
import { useAgents } from '../../composables/agents/use-agents.js'
import { isBuiltinAgentEnabled } from '../../composables/settings/builtin-resource-toggles.js'
import { useTargetWorkspaceScope } from '../../composables/settings/use-workspace-scope.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import InfoHint from '../common/InfoHint.vue'
import SettingRow from './SettingRow.vue'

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
const writable = computed(() => props.squad?.writable !== false)
const deletable = computed(
  () => props.squad?.source !== 'builtin' && props.squad?.writable === true,
)
const {
  scope,
  workspaceId,
  scopeOptions,
  workspaceOptions,
  targetWorkspace,
  workspaceMissing,
  initScope,
} = useTargetWorkspaceScope(() => props.workspaces, isNew)

const draft = shallowRef<Squad | null>(null)
const saving = shallowRef(false)
const memberToAdd = shallowRef('')
const editingRoleId = shallowRef<string | null>(null)

const effectiveWorkspaces = computed<SettingsWorkspace[]>(() => {
  if (isNew.value) {
    return scope.value === 'workspace' && targetWorkspace.value ? [targetWorkspace.value] : []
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

  return writable.value ? t('settings.squads.editTitle') : t('settings.squads.viewTitle')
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

const agentLabelOf = (agentId: string) => {
  const found = validAgents.value.find((row) => row.id === agentId)

  return found ? agentNameOf(found) : agentId
}

const agentDefaultRoleOf = (agentId: string) => {
  const found = validAgents.value.find((row) => row.id === agentId)

  return found ? agentDescriptionOf(found) : ''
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
        members: squadDelegateMembers({ leaderId, members: source.members }).map((member) => ({
          ...member,
        })),
        peerCommunication: source.peerCommunication ?? true,
        maxWakeups: source.maxWakeups ?? defaultSquadMaxWakeups,
        prompt: source.prompt,
      }
    : blank()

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

const setPeerCommunication = (value: unknown) => {
  update({ peerCommunication: Boolean(value) })
}

const setMaxWakeups = (value: unknown) => {
  const parsed = typeof value === 'number' ? value : Number(value)
  update({ maxWakeups: clampSquadMaxWakeups(parsed) })
}

watch([scope, workspaceId, validAgents], () => {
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
    const squad = plain({
      ...current,
      name: current.name.trim() || t('settings.squads.defaultName'),
    })
    const target = scope.value === 'workspace' ? plain(targetWorkspace.value) : null
    const row = props.squad
      ? await api.squads.save(props.squad.path, squad)
      : await api.squads.create(squad, target)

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
    <PForm v-if="draft" :model="draft" :disabled="!writable" class="space-y-4 -me-1.5">
      <div :class="isNew ? 'grid gap-3 sm:grid-cols-2' : ''">
        <PFormItem :label="t('settings.squads.name.label')" label-class="text-xs font-medium">
          <PInput
            :model-value="draft.name"
            :max-length="120"
            :placeholder="t('settings.squads.name.placeholder')"
            @update:model-value="setText('name', $event)"
          />
        </PFormItem>

        <div v-if="isNew" class="flex flex-col gap-3">
          <PFormItem :label="t('settings.agents.target.label')" label-class="text-xs font-medium">
            <PSelect v-model="scope" class="w-full" :options="scopeOptions" />
          </PFormItem>

          <PFormItem
            v-if="scope === 'workspace'"
            :label="t('settings.agents.target.workspaceLabel')"
            label-class="text-xs font-medium"
          >
            <PSelect v-model="workspaceId" class="w-full" :options="workspaceOptions" />
          </PFormItem>
        </div>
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

      <div v-if="draft.members.length" class="divide-y rounded-lg border bg-background-100">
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

          <template v-if="writable && editingRoleId === member.agentId" #note>
            <div class="mbs-2">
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

      <div class="ms-auto flex items-center gap-2">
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
      </div>
    </template>
  </PModal>
</template>
