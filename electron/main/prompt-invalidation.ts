/** In-process notification that prompt inputs changed, so their caches skip the next stat check. */
const listeners = new Set<() => void>()

export const onPromptInputsInvalidated = (listener: () => void) => {
  listeners.add(listener)
}

export const invalidatePromptInputs = () => {
  for (const listener of listeners) {
    listener()
  }
}
