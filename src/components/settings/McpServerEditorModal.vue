<script setup lang="ts">
import type {
  McpServerConfig,
  McpServerDraft,
  McpServerInfo,
} from '../../../shared/mcp/mcp-schema.js'
import type { Diagnostic } from '@codemirror/lint'
import type { DeepReadonly } from 'vue'
import { onUnmounted, shallowRef, watch } from 'vue'
import { isRecord, messageOf } from '../../../shared/core/guards.js'
import { parseMcpServerConfig } from '../../../shared/mcp/mcp-schema.js'
import { errorText } from '../../i18n/errors.js'
import {
  diagnosticsOf,
  formattedJsonOf,
  prettyJson,
  problemAt,
  problemIn,
  type JsonProblem,
} from '../../settings/json-text.js'
import CodeEditor from '../editor/CodeEditor.vue'

const props = defineProps<{
  server: DeepReadonly<McpServerInfo> | null
  servers: readonly DeepReadonly<McpServerInfo>[]
  save: (draft: McpServerDraft) => Promise<void>
}>()
const open = defineModel<boolean>({ required: true })

const { t } = useI18n()

// A shape to replace, not to learn from: one key per server
const TEMPLATE = `{
  "example": {
    "command": "npx",
    "args": ["-y", "@some/mcp-server"]
  }
}`

const text = shallowRef('')
const saving = shallowRef(false)
const error = shallowRef('')

watch(
  open,
  (visible) => {
    if (!visible) {
      return
    }

    const server = props.server

    text.value = server ? JSON.stringify({ [server.id]: server.config }, null, 2) : ''
    error.value = ''
  },
  { immediate: true },
)

const configsOf = (raw: string): { configs: Record<string, McpServerConfig> } | JsonProblem => {
  let value: unknown

  try {
    value = JSON.parse(raw)
  } catch (cause) {
    return problemAt(
      raw,
      t('settings.mcp.paste.invalidJson', {
        message: messageOf(cause),
      }),
    )
  }

  if (!isRecord(value)) {
    return { error: t('settings.mcp.paste.notObject'), from: 0, to: raw.length }
  }

  const source =
    isRecord(value.mcpServers) && Object.keys(value).length === 1 ? value.mcpServers : value

  const configs: Record<string, McpServerConfig> = {}

  for (const [id, entry] of Object.entries(source)) {
    try {
      configs[id] = parseMcpServerConfig(entry)
    } catch (cause) {
      return problemIn(raw, id, `${id}: ${errorText(cause)}`)
    }
  }

  return { configs }
}

const validate = (raw: string): Diagnostic[] => {
  if (!raw.trim()) {
    return []
  }

  const parsed = configsOf(raw)

  return diagnosticsOf('error' in parsed ? parsed : undefined)
}

let settled: ReturnType<typeof setTimeout> | undefined

// The editor underlines the character; the note carries the sentence, before any button press
watch(text, (value) => {
  clearTimeout(settled)

  settled = setTimeout(() => {
    if (!value.trim()) {
      error.value = ''

      return
    }

    const parsed = configsOf(value)

    error.value = 'error' in parsed ? parsed.error : ''
  }, 250)
})

onUnmounted(() => clearTimeout(settled))

const format = () => {
  const formatted = prettyJson(text.value)

  if ('message' in formatted) {
    error.value = t('settings.mcp.paste.invalidJson', { message: formatted.message })

    return
  }

  text.value = formatted.text
  error.value = ''
}

const save = async () => {
  const raw = text.value

  if (!raw.trim()) {
    error.value = t('settings.mcp.paste.empty')

    return
  }

  const parsed = configsOf(raw)

  if ('error' in parsed) {
    error.value = parsed.error

    return
  }

  const ids = Object.keys(parsed.configs)
  const edited = props.server

  // One row edits one server; a second key would be a create, which the add flow is for
  if (edited && ids.length !== 1) {
    error.value = t('settings.mcp.paste.single')

    return
  }

  const conflicts = ids.filter((id) =>
    props.servers.some((entry) => entry.id === id && entry.id !== edited?.id),
  )

  if (conflicts.length > 0) {
    error.value = t('settings.mcp.paste.exists', { ids: conflicts.join(', ') })

    return
  }

  error.value = ''
  saving.value = true

  try {
    for (const id of ids) {
      await props.save({
        id,
        config: parsed.configs[id],
        ...(edited && edited.id !== id ? { previousId: edited.id } : {}),
      })
    }

    open.value = false
  } catch (cause) {
    error.value = errorText(cause)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <PModal
    v-model="open"
    closeable
    width="40rem"
    initial-focus=".cm-content"
    content-class="scrollbar-gutter-stable"
    :heading="server ? t('settings.mcp.editTitle') : t('settings.mcp.paste.title')"
    :subtitle="server ? t('settings.mcp.editSubtitle') : t('settings.mcp.paste.subtitle')"
    :close-on-outside-click="false"
    :close-on-press-escape="!saving"
  >
    <div class="relative pxd-input--border h-64 overflow-hidden rounded-md bg-background-100">
      <CodeEditor
        v-model="text"
        :placeholder="TEMPLATE"
        :readonly="saving"
        :validate="validate"
        :format-paste="formattedJsonOf"
        autofocus
        @submit="save"
      />

      <PAlert v-if="error" variant="error" class="absolute inset-x-1 bottom-1 z-1" :text="error" />
    </div>

    <p class="mt-2 text-xs text-foreground-secondary">
      {{ t('settings.mcp.serialToolsHint') }}
    </p>

    <template #footer>
      <PButton :disabled="saving" @click="open = false">
        {{ t('settings.mcp.cancel') }}
      </PButton>

      <div class="space-x-3">
        <PButton :disabled="saving" @click="format">
          {{ t('settings.mcp.paste.format') }}
        </PButton>

        <PButton variant="primary" :loading="saving" @click="save">
          {{ server ? t('settings.mcp.save') : t('settings.mcp.paste.add') }}
        </PButton>
      </div>
    </template>
  </PModal>
</template>
