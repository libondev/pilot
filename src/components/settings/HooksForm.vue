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
      <PFormItem>
        <template #label>
          <span class="text-xs text-foreground">{{ t(label('event')) }}</span>
        </template>

        <PSelect
          class="w-full"
          position="bottom-end"
          :model-value="model.event"
          :options="eventOptions"
          :aria-label="t(label('event'))"
          @update:model-value="model.event = $event as HookEvent"
        />
      </PFormItem>

      <PFormItem>
        <template #label>
          <span class="text-xs text-foreground">{{ fieldLabel('group.matcher') }}</span>
        </template>

        <PInput
          v-model="model.group.matcher"
          class="w-full"
          :aria-label="fieldLabel('group.matcher')"
        />
      </PFormItem>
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
          <PFormItem v-if="handler.type === 'command'" required>
            <template #label>
              <span class="text-xs text-foreground">{{ fieldLabel('command.command') }}</span>
            </template>

            <PInput
              v-model="handler.command"
              class="w-full"
              :aria-label="fieldLabel('command.command')"
            />
          </PFormItem>

          <PFormItem v-if="handler.type === 'http'" required>
            <template #label>
              <span class="text-xs text-foreground">{{ fieldLabel('http.url') }}</span>
            </template>

            <PInput v-model="handler.url" class="w-full" :aria-label="fieldLabel('http.url')" />
          </PFormItem>

          <template v-if="handler.type === 'mcp_tool'">
            <PFormItem required>
              <template #label>
                <span class="text-xs text-foreground">{{ fieldLabel('mcp_tool.server') }}</span>
              </template>

              <PInput
                v-model="handler.server"
                class="w-full"
                :aria-label="fieldLabel('mcp_tool.server')"
              />
            </PFormItem>

            <PFormItem required>
              <template #label>
                <span class="text-xs text-foreground">{{ fieldLabel('mcp_tool.tool') }}</span>
              </template>

              <PInput
                v-model="handler.tool"
                class="w-full"
                :aria-label="fieldLabel('mcp_tool.tool')"
              />
            </PFormItem>
          </template>

          <PFormItem v-if="handler.type === 'prompt' || handler.type === 'agent'">
            <template #label>
              <span class="text-xs text-foreground">{{ fieldLabel('model.model') }}</span>
            </template>

            <PInput
              v-model="handler.model"
              class="w-full"
              :aria-label="fieldLabel('model.model')"
            />
          </PFormItem>

          <PFormItem>
            <template #label>
              <span class="text-xs text-foreground">{{ fieldLabel('common.if') }}</span>
            </template>

            <PInput v-model="handler.if" class="w-full" :aria-label="fieldLabel('common.if')" />
          </PFormItem>

          <PFormItem>
            <template #label>
              <span class="text-xs text-foreground">{{ fieldLabel('common.timeout') }}</span>
            </template>

            <PInputNumber
              :model-value="handler.timeout"
              :min="0"
              :controls="false"
              align="left"
              class="w-full"
              :aria-label="fieldLabel('common.timeout')"
              @update:model-value="setNumber(handler, 'timeout', $event)"
            />
          </PFormItem>

          <PFormItem>
            <template #label>
              <span class="text-xs text-foreground">{{ fieldLabel('common.statusMessage') }}</span>
            </template>

            <PInput
              v-model="handler.statusMessage"
              class="w-full"
              :aria-label="fieldLabel('common.statusMessage')"
            />
          </PFormItem>

          <PFormItem>
            <template #label>
              <span class="text-xs text-foreground">{{ fieldLabel('common.onFailure') }}</span>
            </template>

            <PSelect
              class="w-full"
              position="bottom-end"
              :model-value="handler.onFailure ?? 'continue'"
              :options="onFailureOptions"
              :aria-label="fieldLabel('common.onFailure')"
              @update:model-value="setEnum(handler, 'onFailure', $event)"
            />
          </PFormItem>

          <PFormItem v-if="handler.type === 'command'">
            <template #label>
              <span class="text-xs text-foreground">{{ fieldLabel('command.shell') }}</span>
            </template>

            <PSelect
              class="w-full"
              position="bottom-end"
              :model-value="handler.shell ?? ''"
              :options="shellOptions"
              :aria-label="fieldLabel('command.shell')"
              @update:model-value="setShell(handler, $event)"
            />
          </PFormItem>

          <label class="flex items-center gap-2">
            <PSwitch
              :model-value="handler.once === true"
              :aria-label="fieldLabel('common.once')"
              @change="setBoolean(handler, 'once', $event)"
            />
            <span class="text-xs">{{ fieldLabel('common.once') }}</span>
          </label>

          <label class="flex items-center gap-2">
            <PSwitch
              :model-value="handler.async === true"
              :aria-label="fieldLabel('common.async')"
              @change="setBoolean(handler, 'async', $event)"
            />
            <span class="text-xs">{{ fieldLabel('common.async') }}</span>
          </label>

          <label class="flex items-center gap-2">
            <PSwitch
              :model-value="handler.asyncRewake === true"
              :aria-label="fieldLabel('common.asyncRewake')"
              @change="setBoolean(handler, 'asyncRewake', $event)"
            />
            <span class="text-xs">{{ fieldLabel('common.asyncRewake') }}</span>
          </label>
        </div>

        <div class="mt-3 grid gap-2">
          <PFormItem v-if="handler.type === 'command'">
            <template #label>
              <span class="text-xs text-foreground">{{ fieldLabel('command.args') }}</span>
            </template>

            <PTextarea
              :model-value="linesOf(handler.args)"
              :rows="3"
              :aria-label="fieldLabel('command.args')"
              @update:model-value="setLines(handler, 'args', $event)"
            />
          </PFormItem>

          <PFormItem v-if="handler.type === 'http'">
            <template #label>
              <span class="text-xs text-foreground">{{ fieldLabel('http.headers') }}</span>
            </template>

            <PTextarea
              :model-value="headersOf(handler)"
              :rows="3"
              :aria-label="fieldLabel('http.headers')"
              data-agent-secret
              @update:model-value="setHeaders(handler, $event)"
            />
          </PFormItem>

          <PFormItem v-if="handler.type === 'http'">
            <template #label>
              <span class="text-xs text-foreground">{{ fieldLabel('http.allowedEnvVars') }}</span>
            </template>

            <PTextarea
              :model-value="linesOf(handler.allowedEnvVars)"
              :rows="3"
              :aria-label="fieldLabel('http.allowedEnvVars')"
              @update:model-value="setLines(handler, 'allowedEnvVars', $event)"
            />
          </PFormItem>

          <PFormItem v-if="handler.type === 'mcp_tool'">
            <template #label>
              <span class="text-xs text-foreground">{{ fieldLabel('mcp_tool.input') }}</span>
            </template>

            <PTextarea
              :model-value="inputOf(handler)"
              :rows="4"
              :aria-label="fieldLabel('mcp_tool.input')"
              @update:model-value="setInput(handler, $event)"
            />
          </PFormItem>

          <PFormItem v-if="handler.type === 'prompt' || handler.type === 'agent'" required>
            <template #label>
              <span class="text-xs text-foreground">{{ fieldLabel('model.prompt') }}</span>
            </template>

            <PTextarea
              v-model="handler.prompt"
              :rows="4"
              :aria-label="fieldLabel('model.prompt')"
            />
          </PFormItem>
        </div>
      </div>
    </div>

    <PButton @click="addHandler">{{ t(label('addHandler')) }}</PButton>
  </div>
</template>
