/**
 * Canvas needs a concrete color, not a `var(...)` reference. Cache per color string; a theme switch
 * has to clear the cache, because the variable now resolves to another value.
 */
export const createColorResolver = (probeParent?: () => HTMLElement | undefined) => {
  const resolved = new Map<string, string>()

  return {
    resolve: (color: string) => {
      const cached = resolved.get(color)

      if (cached) {
        return cached
      }

      const probe = document.createElement('span')
      probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none'
      probe.style.color = color
      ;(probeParent?.() ?? document.body).append(probe)
      const value = getComputedStyle(probe).color || color
      probe.remove()
      resolved.set(color, value)

      return value
    },
    clear: () => resolved.clear(),
  }
}
