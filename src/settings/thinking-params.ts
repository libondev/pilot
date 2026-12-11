import type { ProviderThinkingParams } from '../../shared/providers/model-provider-schema.js'
import type { ThinkingFormatPreset } from '../../shared/providers/thinking-params.js'
import { isNil } from 'pxd/utils/is'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { thinkingParamLevels } from '../../shared/providers/model-provider-schema.js'
import { thinkingFormatPresets } from '../../shared/providers/thinking-params.js'

/** The label half of the format list; values are message keys. */
const formatKeys: Record<string, string> = {
  thinking: 'settings.providers.thinkingFormats.thinkingType',
  enable_thinking: 'settings.providers.thinkingFormats.enableThinking',
  chat_template_kwargs: 'settings.providers.thinkingFormats.qwenChatTemplate',
  reasoning_effort: 'settings.providers.thinkingFormats.reasoningEffort',
}

/** Entries of the thinking-format select: auto first, the known formats, then hand-written JSON. */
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
 * Which select entry a configuration is: `auto` when nothing is set, the preset whose per-level
 * parameters it reproduces, or `custom`. A configuration saved before the select still reads back.
 */
export const thinkingFormatIdOf = (params: ProviderThinkingParams | undefined): string => {
  if (!params || thinkingParamLevels.every((level) => isNil(params[level]))) {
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
