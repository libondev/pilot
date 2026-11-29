<script setup lang="ts">
import type { HookHandlerType } from '../../../shared/hooks/fields.js'
import type { CommonHookHandler, HookEvent, HookMatcherGroup } from '../../../shared/hooks/types.js'
import { isRecord } from '../../../shared/core/guards.js'
import { hookHandlerTypes } from '../../../shared/hooks/fields.js'
import { wiredHookEvents } from '../../../shared/hooks/types.js'

const model = defineModel<{ event: HookEvent; group: HookMatcherGroup }>({ required: true })
const { t } = useI18n()

const label = (key: string) => `settings.hooks.form.${key}`
const fieldLabel = (key: string) => t(`settings.hooks.guide.fields.${key}`)

const eventOptions = wiredHookEvents.map((event) => ({ value: event, label: event }))
const typeOptions = hookHandlerTypes.map((type) => ({ value: type, label: type }))
const onFailureOptions = [
  { value: 'continue', label: 'continue' },
  { value: 'block', label: 'block' },
]
const shellOptions = [
  { value: '', label: t(label('defaultShell')) },
  { value: 'bash', label: 'bash' },
  { value: 'powershell', label: 'powershell' },
]

const group = () => model.value.group

const emptyHandler = (type: HookHandlerType): CommonHookHandler => {
  switch (type) {
    case 'command':
      return { type: 'command', command: '' }
    case 'http':
      return { type: 'http', url: '' }
    case 'mcp_tool':
      return { type: 'mcp_tool', server: '', tool: '' }
    case 'prompt':
    case 'agent':
      return { type, prompt: '' }
  }
}

const addHandler = () => {
  group().hooks.push(emptyHandler('command'))
}

const removeHandler = (index: number) => {
  group().hooks.splice(index, 1)
}

const changeHandlerType = (index: number, value: unknown) => {
  if (typeof value !== 'string' || !hookHandlerTypes.includes(value as HookHandlerType)) {
    return
  }

  group().hooks[index] = emptyHandler(value as HookHandlerType)
}

const linesOf = (values: readonly string[] | undefined) => values?.join('\n') ?? ''

const setLines = (
  handler: CommonHookHandler,
  key: 'args' | 'allowedEnvVars',
  value: string | number | undefined,
) => {
  if (typeof value !== 'string') {
    return
  }

  const lines = value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

  if (key === 'args' && handler.type === 'command') {
    handler.args = lines
  }

  if (key === 'allowedEnvVars' && handler.type === 'http') {
    handler.allowedEnvVars = lines
  }
}

const headersOf = (handler: CommonHookHandler) =>
  handler.type === 'http'
    ? Object.entries(handler.headers ?? {})
        .map(([key, value]) => `${key}: ${value}`)
        .join('\n')
    : ''

const setHeaders = (handler: CommonHookHandler, value: string | number | undefined) => {
  if (handler.type !== 'http' || typeof value !== 'string') {
    return
  }

  const headers: Record<string, string> = {}

  for (const line of value.split(/\r?\n/)) {
    const at = line.indexOf(':')

    if (at > 0) {
      headers[line.slice(0, at).trim()] = line.slice(at + 1).trim()
    }
  }

  handler.headers = headers
}

const inputOf = (handler: CommonHookHandler) =>
  handler.type === 'mcp_tool' ? JSON.stringify(handler.input ?? {}, null, 2) : '{}'

const setInput = (handler: CommonHookHandler, value: string | number | undefined) => {
  if (handler.type !== 'mcp_tool' || typeof value !== 'string') {
    return
  }

  try {
    const parsed: unknown = JSON.parse(value)

    if (isRecord(parsed)) {
      handler.input = parsed
    }
  } catch {
    // Keep the last valid value while the user is still typing
  }
}

const setNumber = (
  handler: CommonHookHandler,
  key: 'timeout',
  value: string | number | null | undefined,
) => {
  if (typeof value === 'number') {
    handler[key] = value
  } else {
    delete handler[key]
  }
}

const setBoolean = (
  handler: CommonHookHandler,
  key: 'once' | 'async' | 'asyncRewake',
  value: unknown,
) => {
  if (typeof value === 'boolean') {
    handler[key] = value
  }
}

const setEnum = (handler: CommonHookHandler, key: 'onFailure', value: unknown) => {
  if (value === 'continue' || value === 'block') {
    handler[key] = value
  }
}

const setShell = (handler: CommonHookHandler, value: unknown) => {
  if (handler.type !== 'command') {
    return
  }

  if (value === 'bash' || value === 'powershell') {
    handler.shell = value
  } else {
    delete handler.shell
  }
}
</script>

<template>
  <!-- A hook is a shell command or a prompt that runs on its own, so no field here is a preference -->
  <div class="space-y-3" :data-agent-confirm="t('settings.hooks.form.confirm')">
    <div class="grid gap-2 sm:grid-cols-2">
      <label>
        <span class="text-xs">{{ t(label('event')) }}</span>
        <PSelect
          class="w-full"
          position="bottom-end"
          :model-value="model.event"
          :options="eventOptions"
          :aria-label="t(label('event'))"
          @update:model-value="model.event = $event as HookEvent"
        />
      </label>

      <label>
        <span class="text-xs">{{ fieldLabel('group.matcher') }}</span>
        <PInput
          v-model="model.group.matcher"
          class="w-full"
          :aria-label="fieldLabel('group.matcher')"
        />
      </label>
    </div>

    <div class="divide-y rounded-md border bg-background-100">
      <div v-for="(handler, index) in model.group.hooks" :key="index" class="p-3">
        <div class="flex gap-2">
          <PSelect
            position="bottom-end"
            class="me-auto"
            :model-value="handler.type"
            :options="typeOptions"
            :aria-label="t(label('handlerType'))"
            @update:model-value="changeHandlerType(index, $event)"
          />
          <PButton
            icon-only
            variant="ghost"
            class="text-red-900"
            :aria-label="t(label('removeHandler'))"
            :title="t(label('removeHandler'))"
            @click="removeHandler(index)"
          >
            <ITablerTrash />
          </PButton>
        </div>

        <div class="mt-3 grid gap-2 sm:grid-cols-2">
          <label v-if="handler.type === 'command'">
            <span class="text-xs"
              >{{ fieldLabel('command.command') }} <span class="text-red-900">*</span></span
            >
            <PInput
              v-model="handler.command"
              class="w-full"
              :aria-label="fieldLabel('command.command')"
            />
          </label>

          <label v-if="handler.type === 'http'">
            <span class="text-xs"
              >{{ fieldLabel('http.url') }} <span class="text-red-900">*</span></span
            >
            <PInput v-model="handler.url" class="w-full" :aria-label="fieldLabel('http.url')" />
          </label>

          <template v-if="handler.type === 'mcp_tool'">
            <label>
              <span class="text-xs"
                >{{ fieldLabel('mcp_tool.server') }} <span class="text-red-900">*</span></span
              >
              <PInput
                v-model="handler.server"
                class="w-full"
                :aria-label="fieldLabel('mcp_tool.server')"
              />
            </label>
            <label>
              <span class="text-xs"
                >{{ fieldLabel('mcp_tool.tool') }} <span class="text-red-900">*</span></span
              >
              <PInput
                v-model="handler.tool"
                class="w-full"
                :aria-label="fieldLabel('mcp_tool.tool')"
              />
            </label>
          </template>

          <label v-if="handler.type === 'prompt' || handler.type === 'agent'">
            <span class="text-xs">{{ fieldLabel('model.model') }}</span>
            <PInput
              v-model="handler.model"
              class="w-full"
              :aria-label="fieldLabel('model.model')"
            />
          </label>

          <label>
            <span class="text-xs">{{ fieldLabel('common.if') }}</span>
            <PInput v-model="handler.if" class="w-full" :aria-label="fieldLabel('common.if')" />
          </label>

          <label>
            <span class="text-xs">{{ fieldLabel('common.timeout') }}</span>
            <PNumberInput
              :model-value="handler.timeout"
              :min="0"
              :controls="false"
              align="left"
              class="w-full"
              :aria-label="fieldLabel('common.timeout')"
              @update:model-value="setNumber(handler, 'timeout', $event)"
            />
          </label>

          <label>
            <span class="text-xs">{{ fieldLabel('common.statusMessage') }}</span>
            <PInput
              v-model="handler.statusMessage"
              class="w-full"
              :aria-label="fieldLabel('common.statusMessage')"
            />
          </label>

          <label>
            <span class="text-xs">{{ fieldLabel('common.onFailure') }}</span>
            <PSelect
              class="w-full"
              position="bottom-end"
              :model-value="handler.onFailure ?? 'continue'"
              :options="onFailureOptions"
              :aria-label="fieldLabel('common.onFailure')"
              @update:model-value="setEnum(handler, 'onFailure', $event)"
            />
          </label>

          <label v-if="handler.type === 'command'">
            <span class="text-xs">{{ fieldLabel('command.shell') }}</span>
            <PSelect
              class="w-full"
              position="bottom-end"
              :model-value="handler.shell ?? ''"
              :options="shellOptions"
              :aria-label="fieldLabel('command.shell')"
              @update:model-value="setShell(handler, $event)"
            />
          </label>

          <label class="flex items-center gap-2">
            <PToggle
              :model-value="handler.once === true"
              :aria-label="fieldLabel('common.once')"
              @change="setBoolean(handler, 'once', $event)"
            />
            <span class="text-xs">{{ fieldLabel('common.once') }}</span>
          </label>

          <label class="flex items-center gap-2">
            <PToggle
              :model-value="handler.async === true"
              :aria-label="fieldLabel('common.async')"
              @change="setBoolean(handler, 'async', $event)"
            />
            <span class="text-xs">{{ fieldLabel('common.async') }}</span>
          </label>

          <label class="flex items-center gap-2">
            <PToggle
              :model-value="handler.asyncRewake === true"
              :aria-label="fieldLabel('common.asyncRewake')"
              @change="setBoolean(handler, 'asyncRewake', $event)"
            />
            <span class="text-xs">{{ fieldLabel('common.asyncRewake') }}</span>
          </label>
        </div>

        <div class="mt-3 space-y-2">
          <label v-if="handler.type === 'command'" class="block">
            <span class="text-xs">{{ fieldLabel('command.args') }}</span>
            <PTextarea
              :model-value="linesOf(handler.args)"
              :rows="3"
              :aria-label="fieldLabel('command.args')"
              @update:model-value="setLines(handler, 'args', $event)"
            />
          </label>

          <label v-if="handler.type === 'http'" class="block">
            <span class="text-xs">{{ fieldLabel('http.headers') }}</span>
            <PTextarea
              :model-value="headersOf(handler)"
              :rows="3"
              :aria-label="fieldLabel('http.headers')"
              data-agent-secret
              @update:model-value="setHeaders(handler, $event)"
            />
          </label>

          <label v-if="handler.type === 'http'" class="block">
            <span class="text-xs">{{ fieldLabel('http.allowedEnvVars') }}</span>
            <PTextarea
              :model-value="linesOf(handler.allowedEnvVars)"
              :rows="3"
              :aria-label="fieldLabel('http.allowedEnvVars')"
              @update:model-value="setLines(handler, 'allowedEnvVars', $event)"
            />
          </label>

          <label v-if="handler.type === 'mcp_tool'" class="block">
            <span class="text-xs">{{ fieldLabel('mcp_tool.input') }}</span>
            <PTextarea
              :model-value="inputOf(handler)"
              :rows="4"
              :aria-label="fieldLabel('mcp_tool.input')"
              @update:model-value="setInput(handler, $event)"
            />
          </label>

          <label v-if="handler.type === 'prompt' || handler.type === 'agent'" class="block">
            <span class="text-xs"
              >{{ fieldLabel('model.prompt') }} <span class="text-red-900">*</span></span
            >
            <PTextarea
              v-model="handler.prompt"
              :rows="4"
              :aria-label="fieldLabel('model.prompt')"
            />
          </label>
        </div>
      </div>
    </div>

    <PButton @click="addHandler">{{ t(label('addHandler')) }}</PButton>
  </div>
</template>
