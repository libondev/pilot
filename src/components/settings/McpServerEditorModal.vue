<script setup lang="ts">
import type { McpServerConfig, McpServerInfo } from '../../../shared/mcp/mcp-schema.js'
import type { Diagnostic } from '@codemirror/lint'
import type { DeepReadonly } from 'vue'
import { onUnmounted, ref, watch } from 'vue'
import { isRecord } from '../../../shared/core/guards.js'
import { parseMcpServerConfig } from '../../../shared/mcp/mcp-schema.js'
import { mcpServers, saveMcpServer } from '../../composables/use-mcp-servers.js'
import { errorText } from '../../i18n/errors.js'
import { prettyJson } from '../../settings/json-text.js'
import CodeEditor from '../editor/CodeEditor.vue'

const props = defineProps<{ server: DeepReadonly<McpServerInfo> | null }>()
const open = defineModel<boolean>({ required: true })

const { t } = useI18n()

// A shape to replace, not to learn from: one key per server
const TEMPLATE = `{
  "example": {
    "command": "npx",
    "args": ["-y", "@some/mcp-server"]
  }
}`

const text = ref('')
const saving = ref(false)
const error = ref('')

watch(open, (visible) => {
  if (!visible) {
    return
  }

  const server = props.server

  text.value = server ? JSON.stringify({ [server.id]: server.config }, null, 2) : ''
  error.value = ''
})

/** Where a problem sits in the text, so it can be underlined instead of only described. */
type Problem = { error: string; from: number; to: number }

const problemAt = (raw: string, message: string): Problem => {
  const reported = /position (\d+)/.exec(message)
  const from = Math.min(reported ? Number(reported[1]) : 0, raw.length)

  return { error: message, from, to: Math.min(from + 1, raw.length) }
}

const problemIn = (raw: string, id: string, message: string): Problem => {
  const from = Math.max(raw.indexOf(id), 0)

  return { error: message, from, to: Math.min(from + id.length, raw.length) }
}

const configsOf = (raw: string): { configs: Record<string, McpServerConfig> } | Problem => {
  let value: unknown

  try {
    value = JSON.parse(raw)
  } catch (cause) {
    return problemAt(
      raw,
      t('settings.mcp.paste.invalidJson', {
        message: cause instanceof Error ? cause.message : String(cause),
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

  return 'error' in parsed
    ? [{ from: parsed.from, to: parsed.to, message: parsed.error, severity: 'error' }]
    : []
}

const formatPaste = (raw: string) => {
  const formatted = prettyJson(raw)

  return 'text' in formatted ? formatted.text : undefined
}

let settled: ReturnType<typeof setTimeout> | undefined

// The editor underlines the character; the note carries the sentence, and neither waits for the
// user to press the button to tell them the JSON is broken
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
    mcpServers.value.some((entry) => entry.id === id && entry.id !== edited?.id),
  )

  if (conflicts.length > 0) {
    error.value = t('settings.mcp.paste.exists', { ids: conflicts.join(', ') })

    return
  }

  error.value = ''
  saving.value = true

  try {
    for (const id of ids) {
      await saveMcpServer({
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
    auto-focus-element=".cm-content"
    content-class="scrollbar-gutter-stable"
    :title="server ? t('settings.mcp.editTitle') : t('settings.mcp.paste.title')"
    :subtitle="server ? t('settings.mcp.editSubtitle') : t('settings.mcp.paste.subtitle')"
    :close-on-click-overlay="false"
    :close-on-press-escape="!saving"
  >
    <div class="relative pxd-input--border h-64 overflow-hidden rounded-md bg-background-100">
      <CodeEditor
        v-model="text"
        :placeholder="TEMPLATE"
        :readonly="saving"
        :validate="validate"
        :format-paste="formatPaste"
        autofocus
        @submit="save"
      />

      <PNote v-if="error" variant="error" class="absolute inset-x-1 bottom-1 z-1" :text="error" />
    </div>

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
