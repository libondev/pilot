import { useI18n } from 'vue-i18n'

/** A stored timestamp as the reader sees it: this year's messages drop the year. */
export const useMessageTime = () => {
  const { d } = useI18n()

  return (iso: string): string => {
    const at = new Date(iso)
    const format =
      at.getFullYear() === new Date().getFullYear() ? 'messageTimeThisYear' : 'messageTime'

    return d(at, format)
  }
}

export const useDurationText = () => {
  const { t } = useI18n()

  return (ms: number): string => {
    const total = Math.floor(ms / 1000)

    if (total < 60) {
      return t('chat.duration', { seconds: total })
    }

    const seconds = total % 60
    const minutes = Math.floor(total / 60) % 60
    const hours = Math.floor(total / 3600)

    return hours
      ? t('chat.durationHours', { hours, minutes, seconds })
      : t('chat.durationMinutes', { minutes, seconds })
  }
}
