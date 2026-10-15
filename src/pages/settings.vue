<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'

const api = window.electronAPI
const installed = ref(false)
const busy = ref(false)
const installError = ref('')
const settingsError = ref('')
const settings = ref<Record<string, string>>({})
const draftKey = ref('')
const draftValue = ref('')

let off: (() => void) | undefined

const describe = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

// The store reports the last readable value plus why it failed, so a broken file shows up here
// instead of leaving stale settings on screen
const apply = (state: { value: Record<string, string>; error: string | null }) => {
  settings.value = state.value
  settingsError.value = state.error ?? ''
}

// A patch is the only safe write: the CLI writes the same file from its own process and a snapshot
// would drop its changes. Local state is left to the change event, so the page always shows the file
const patch = async (changes: Record<string, string | null>) => {
  settingsError.value = ''

  try {
    await api.settings.update(changes)
    return true
  } catch (cause) {
    settingsError.value = describe(cause)
    return false
  }
}

const submit = async () => {
  const key = draftKey.value.trim()
  if (!key) {
    return
  }

  if (await patch({ [key]: draftValue.value })) {
    draftKey.value = ''
    draftValue.value = ''
  }
}

const remove = (key: string) => patch({ [key]: null })

const toggleCli = async (value: unknown) => {
  busy.value = true
  installError.value = ''

  try {
    await (value ? api.cli.install() : api.cli.uninstall())
    installed.value = await api.cli.status()
  } catch (cause) {
    installError.value = describe(cause)
  } finally {
    busy.value = false
  }
}

onMounted(async () => {
  try {
    installed.value = await api.cli.status()
  } catch (cause) {
    installError.value = describe(cause)
  }

  try {
    apply(await api.settings.get())
  } catch (cause) {
    settingsError.value = describe(cause)
  }

  off = api.settings.onChange(apply)
})

onUnmounted(() => off?.())
</script>

<template>
  <section class="p-4 flex flex-col gap-4">
    <div class="flex items-center gap-3">
      <PToggle :model-value="installed" :loading="busy" @update:model-value="toggleCli" />

      <div class="min-w-0 flex-1">
        <div>命令行工具</div>
        <div class="text-sm opacity-60">安装后可在终端用 pilot 命令读写下面的设置</div>
      </div>
    </div>

    <!-- Errors carry the full command and stderr, so keep the line breaks when showing them -->
    <PNote v-if="installError" variant="error" class="font-mono text-xs whitespace-pre-wrap">{{
      installError
    }}</PNote>
    <PNote v-else-if="installed" variant="success">已加入 PATH，新开的终端才生效</PNote>

    <div class="flex flex-col gap-2">
      <div class="text-sm opacity-60">设置</div>

      <PNote v-if="settingsError" variant="error" class="font-mono text-xs whitespace-pre-wrap">{{
        settingsError
      }}</PNote>

      <div v-else class="flex flex-col gap-1">
        <div v-for="(value, key) in settings" :key="key" class="flex items-center gap-2">
          <code class="min-w-0 flex-1 truncate">{{ key }}</code>
          <span class="min-w-0 flex-1 truncate opacity-70">{{ value }}</span>
          <PButton variant="ghost" size="xs" @click="remove(key)">删除</PButton>
        </div>

        <div v-if="!Object.keys(settings).length" class="text-sm opacity-60">（空）</div>
      </div>

      <div class="flex items-center gap-2">
        <PInput v-model="draftKey" size="sm" placeholder="key" class="flex-1" @change="submit" />
        <PInput
          v-model="draftValue"
          size="sm"
          placeholder="value"
          class="flex-1"
          @change="submit"
        />
        <PButton variant="primary" size="sm" @click="submit">保存</PButton>
      </div>

      <div class="text-sm opacity-60">
        这里和 <code>pilot settings set</code> 改的是同一个文件，任何一边改完另一边都会自动刷新。
      </div>
    </div>
  </section>
</template>
