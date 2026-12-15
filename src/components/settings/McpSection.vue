<script setup lang="ts">
import type { McpServerConfig, McpServerInfo } from '../../../shared/mcp/mcp-schema.js'
import type { DeepReadonly } from 'vue'
import { computed, onMounted, ref, shallowRef } from 'vue'
import { useMcpServers } from '../../composables/use-mcp-servers.js'
import { errorText } from '../../i18n/errors.js'
import McpServerEditorModal from './McpServerEditorModal.vue'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'

type ServerView = DeepReadonly<McpServerInfo>

const { t } = useI18n()
const {
  authorizeMcpServer,
  deleteMcpServer,
  mcpServers,
  mcpServersError,
  mcpServersLoading,
  refreshMcpServers,
  restartMcpServer,
  saveMcpServer,
} = useMcpServers()

const editorOpen = shallowRef(false)
const editing = shallowRef<ServerView | null>(null)

// The section's own failures: the connection errors belong to the server row that produced them
const actionError = shallowRef('')
const busy = ref<Record<string, boolean>>({})

const isDisabled = (server: ServerView) => server.config.disabled === true

const statusText = (server: ServerView) => {
  if (server.status === 'off') {
    return isDisabled(server) ? t('settings.mcp.status.off') : t('settings.mcp.status.idle')
  }

  if (server.status === 'connecting') {
    return t('settings.mcp.status.connecting')
  }

  if (server.status === 'needs-auth') {
    return t('settings.mcp.status.needsAuth')
  }

  if (server.status === 'error') {
    return t('settings.mcp.status.error')
  }

  return t('settings.mcp.status.ready', server.toolCount)
}

const endpointOf = (server: ServerView) =>
  server.config.type === 'http'
    ? (server.config.url ?? '')
    : [server.config.command, ...(server.config.args ?? [])].join(' ')

const statusVariant = (server: ServerView) => {
  if (server.status === 'ready') {
    return 'green'
  }

  if (server.status === 'error') {
    return 'red'
  }

  if (server.status === 'needs-auth' || (server.status === 'off' && !isDisabled(server))) {
    return 'amber'
  }

  return 'gray-subtle'
}

const openCreate = () => {
  editing.value = null
  editorOpen.value = true
}

const openEdit = (server: ServerView) => {
  editing.value = server
  editorOpen.value = true
}

const run = async (server: ServerView, task: () => Promise<void>) => {
  actionError.value = ''
  busy.value[server.id] = true

  try {
    await task()
  } catch (cause) {
    actionError.value = errorText(cause)
  } finally {
    busy.value[server.id] = false
  }
}

// Rebuilt field by field: the row holds a readonly copy, and the payload that crosses IPC is plain
const configOf = (server: ServerView, disabled: boolean): McpServerConfig => ({
  type: server.config.type,
  ...(server.config.command ? { command: server.config.command } : {}),
  ...(server.config.args ? { args: [...server.config.args] } : {}),
  ...(server.config.env ? { env: { ...server.config.env } } : {}),
  ...(server.config.cwd ? { cwd: server.config.cwd } : {}),
  ...(server.config.url ? { url: server.config.url } : {}),
  ...(server.config.headers ? { headers: { ...server.config.headers } } : {}),
  ...(disabled ? { disabled: true } : {}),
})

const toggle = (server: ServerView, value: unknown) => {
  if (typeof value !== 'boolean') {
    return
  }

  void run(server, () => saveMcpServer({ id: server.id, config: configOf(server, !value) }))
}

const restart = (server: ServerView) => {
  void run(server, () => restartMcpServer(server.id))
}

// Stays pending until the browser comes back, which is why the row keeps its busy state
const authorize = (server: ServerView) => {
  void run(server, () => authorizeMcpServer(server.id))
}

// One popover covers every row, so the row under it is tracked here; the id is kept past close
// because the popover still renders the description through its leave transition.
const removing = shallowRef<string | null>(null)

const confirmRemove = async () => {
  const id = removing.value

  if (!id) {
    return
  }

  try {
    await deleteMcpServer(id)
  } catch (cause) {
    actionError.value = errorText(cause)
  }
}

const empty = computed(
  () => !mcpServers.value.length && !mcpServersError.value && !mcpServersLoading.value,
)

onMounted(() => {
  void refreshMcpServers()
})
</script>

<template>
  <SettingsSection :title="t('settings.mcp.title')" :hint="t('settings.mcp.hint')">
    <template #actions>
      <PButton class="shrink-0" variant="primary" @click="openCreate">
        {{ t('settings.mcp.add') }}
      </PButton>
    </template>

    <div class="space-y-3">
      <PAlert v-if="mcpServersError" variant="error">{{ mcpServersError }}</PAlert>

      <PAlert v-if="actionError" variant="error">{{ actionError }}</PAlert>

      <p v-if="mcpServersLoading && !mcpServers.length" class="text-xs text-foreground-secondary">
        {{ t('settings.mcp.loading') }}
      </p>

      <PEmpty v-if="empty" :heading="t('settings.mcp.emptyTitle')">
        <template #icon>
          <ITablerPlug class="text-4xl" />
        </template>

        <PButton @click="openCreate">{{ t('settings.mcp.add') }}</PButton>
      </PEmpty>

      <PPopconfirm
        v-else-if="mcpServers.length"
        trigger-selector="[data-remove-server]"
        class="w-full"
        :heading="t('settings.mcp.deleteTitle')"
        :description="t('settings.mcp.deleteDescription', { name: removing ?? '' })"
        :confirm-text="t('settings.mcp.deleteConfirm')"
        :cancel-text="t('settings.mcp.cancel')"
        confirm-variant="error"
        position="bottom-end"
        @confirm="confirmRemove"
      >
        <div class="divide-y w-full rounded-lg border bg-background-100">
          <SettingRow
            v-for="server in mcpServers"
            :key="server.id"
            :label="server.id"
            :label-class="isDisabled(server) ? 'line-through text-foreground-secondary' : ''"
            :description="endpointOf(server)"
          >
            <template #badge>
              <PTag>{{ server.config.type }}</PTag>

              <PTag :variant="statusVariant(server)">{{ statusText(server) }}</PTag>
            </template>

            <template #default>
              <PButton
                v-if="server.status === 'needs-auth'"
                size="xs"
                variant="primary"
                class="rounded-md"
                :loading="busy[server.id]"
                @click="authorize(server)"
              >
                {{ t('settings.mcp.authorize') }}
              </PButton>

              <PButton
                icon-only
                size="xs"
                variant="ghost"
                class="text-red-900"
                data-remove-server
                :title="t('settings.mcp.delete')"
                :aria-label="t('settings.mcp.delete')"
                :data-agent-confirm="t('settings.mcp.deleteDescription', { name: server.id })"
                @click="removing = server.id"
              >
                <ITablerTrash />
              </PButton>

              <PButton
                icon-only
                size="xs"
                variant="ghost"
                :title="t('settings.mcp.edit')"
                :aria-label="t('settings.mcp.edit')"
                @click="openEdit(server)"
              >
                <ITablerPencil />
              </PButton>

              <PButton
                icon-only
                size="xs"
                variant="ghost"
                :disabled="busy[server.id] || isDisabled(server)"
                :title="t('settings.mcp.restart')"
                :aria-label="t('settings.mcp.restart')"
                @click="restart(server)"
              >
                <ITablerRefresh />
              </PButton>

              <PSwitch
                class="ms-1"
                :model-value="!isDisabled(server)"
                :disabled="busy[server.id]"
                :aria-label="t('settings.mcp.enable')"
                @change="toggle(server, $event)"
              />
            </template>

            <template #note>
              <p v-if="server.error" class="whitespace-pre-wrap break-all text-xs text-red-900">
                {{ errorText(server.error) }}
              </p>
            </template>
          </SettingRow>
        </div>
      </PPopconfirm>
    </div>

    <McpServerEditorModal
      v-model="editorOpen"
      :server="editing"
      :servers="mcpServers"
      :save="saveMcpServer"
    />
  </SettingsSection>
</template>
