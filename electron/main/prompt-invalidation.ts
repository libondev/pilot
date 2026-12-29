/** In-process notification that prompt inputs changed, so their caches skip the next stat check. */
const listeners = new Set<(keys?: readonly string[]) => void>()

// `keys` names the settings that changed; undefined means every prompt input may have changed.
export const onPromptInputsInvalidated = (listener: (keys?: readonly string[]) => void) => {
  listeners.add(listener)
}

export const invalidatePromptInputs = (keys?: readonly string[]) => {
  for (const listener of listeners) {
    listener(keys)
  }
}
