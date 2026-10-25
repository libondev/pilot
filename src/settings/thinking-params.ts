import type { ProviderThinkingParams } from '../../shared/providers/model-provider-schema.js'
import type { ThinkingSwitchPreset } from '../../shared/providers/thinking-params.js'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { thinkingParamLevels } from '../../shared/providers/model-provider-schema.js'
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

/**
 * The entries of the provider form's thinking-switch select: auto-detection first, the known
 * switches next, and hand-written JSON last.
 */
export const useThinkingSwitchOptions = () => {
  const { t } = useI18n()

  return computed(() => [
    { value: 'auto', label: t('settings.providers.thinkingSwitches.auto') },
    ...thinkingSwitchPresets.map((preset: ThinkingSwitchPreset) => ({
      value: preset.id,
      label: t(switchKeys[preset.id] ?? ''),
    })),
    { value: 'custom', label: t('settings.providers.thinkingSwitches.custom') },
  ])
}

/**
 * Which select entry a thinking configuration is: `auto` when nothing is set, the id of the preset
 * whose per-level parameters it reproduces exactly, or `custom`. The form derives the selection
 * from the stored parameters, so a configuration saved before this select existed still reads back
 * as the switch that produced it.
 */
export const thinkingSwitchIdOf = (params: ProviderThinkingParams | undefined): string => {
  if (!params || thinkingParamLevels.every((level) => params[level] === undefined)) {
    return 'auto'
  }

  return (
    thinkingSwitchPresets.find((preset) =>
      thinkingParamLevels.every(
        (level) => JSON.stringify(params[level]) === JSON.stringify(preset.params[level]),
      ),
    )?.id ?? 'custom'
  )
}
