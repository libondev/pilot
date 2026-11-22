import { useI18n } from 'vue-i18n'

/** A stored timestamp as the reader sees it: this year's messages drop the year. */
export const useMessageTime = () => {
  const { d } = useI18n()

  return (iso: string) => {
    const at = new Date(iso)
    const format =
      at.getFullYear() === new Date().getFullYear() ? 'messageTimeThisYear' : 'messageTime'

    return d(at, format)
  }
}
