/** A built-in tool reads as the catalog's copy; a tool no catalog knows keeps the name it reported. */
export const useToolLabel = () => {
  const i18n = useI18n()

  return (name: string, fallback?: string) => {
    const key = `tools.${name}.label`

    return i18n.te(key) ? i18n.t(key) : (fallback ?? name)
  }
}
