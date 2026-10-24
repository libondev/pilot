import type { ThinkingSwitchPreset } from '../../shared/providers/thinking-params.js'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { thinkingSwitchPresets } from '../../shared/providers/thinking-params.js'

/**
 * The label half of the switch list in shared/providers/thinking-params.ts. Values are message
 * keys, not translations, so the catalogs stay the only place a string lives.
 */
const switchKeys: Record<string, string> = {
  'thinking-type': 'settings.providers.thinkingSwitches.thinkingType',
  'enable-thinking': 'settings.providers.thinkingSwitches.enableThinking',
  'qwen-chat-template': 'settings.providers.thinkingSwitches.qwenChatTemplate',
  'reasoning-effort': 'settings.providers.thinkingSwitches.reasoningEffort',
}

/** Quick-fill options for the per-level parameter fields, reactive to the active locale. */
export const useThinkingSwitchOptions = () => {
  const { t } = useI18n()

  return computed(() => [
    { value: '', label: t('settings.providers.thinkingSwitches.clear') },
    ...thinkingSwitchPresets.map((preset: ThinkingSwitchPreset) => ({
      value: preset.id,
      label: t(switchKeys[preset.id] ?? ''),
    })),
  ])
}
