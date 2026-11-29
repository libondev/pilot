/** A list heading that carries its count only when a count says something. */
export const useGroupTitle = () => {
  const { t } = useI18n()

  return (title: string, count: number) =>
    count > 1 ? t('settings.groupTitle', { title, count }) : title
}
