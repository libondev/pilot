import type { ProviderThinkingParams } from '../../shared/providers/model-provider-schema.js'
import type { ThinkingFormatPreset } from '../../shared/providers/thinking-params.js'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { thinkingParamLevels } from '../../shared/providers/model-provider-schema.js'
import { thinkingFormatPresets } from '../../shared/providers/thinking-params.js'

/**
 * The label half of the format list in shared/providers/thinking-params.ts. Values are message
 * keys, not translations, so the catalogs stay the only place a string lives.
 */
const formatKeys: Record<string, string> = {
  thinking: 'settings.providers.thinkingFormats.thinkingType',
  enable_thinking: 'settings.providers.thinkingFormats.enableThinking',
  chat_template_kwargs: 'settings.providers.thinkingFormats.qwenChatTemplate',
  reasoning_effort: 'settings.providers.thinkingFormats.reasoningEffort',
}

/**
 * The entries of the provider form's thinking-format select: auto-detection first, the known
 * formats next, and hand-written JSON last.
 */
export const useThinkingFormatOptions = () => {
  const { t } = useI18n()

  return computed(() => [
    { value: 'auto', label: t('settings.providers.thinkingFormats.auto') },
    ...thinkingFormatPresets.map((preset: ThinkingFormatPreset) => ({
      value: preset.id,
      label: t(formatKeys[preset.id] ?? ''),
    })),
    { value: 'custom', label: t('settings.providers.thinkingFormats.custom') },
  ])
}

/**
 * Which select entry a thinking configuration is: `auto` when nothing is set, the id of the preset
 * whose per-level parameters it reproduces exactly, or `custom`. The form derives the selection
 * from the stored parameters, so a configuration saved before this select existed still reads back
 * as the format that produced it.
 */
export const thinkingFormatIdOf = (params: ProviderThinkingParams | undefined): string => {
  if (!params || thinkingParamLevels.every((level) => params[level] === undefined)) {
    return 'auto'
  }

  return (
    thinkingFormatPresets.find((preset) =>
      thinkingParamLevels.every(
        (level) => JSON.stringify(params[level]) === JSON.stringify(preset.params[level]),
      ),
    )?.id ?? 'custom'
  )
}
