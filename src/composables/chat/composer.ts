import { computed, ref } from 'vue'
import { electronApi as api } from '../../ipc/electron-api.js'
import { active, activeDraft } from './state.js'

/**
 * The unsent text of the open conversation. The text itself lives in the composer ref; the main
 * process keeps a copy per conversation id, written through one debounced save.
 */

export const composer = ref('')

// One debounce for the whole app: only one conversation is open at a time, and the id is captured
// when the text is queued so a pending save can never land on the conversation the user just
// switched to.
const draftSaveDelayMs = 400

let pendingSave: { id: string; text: string } | undefined
let saveTimer: ReturnType<typeof setTimeout> | undefined

/** Drops the queued save and hands it back, so the caller decides whether it still lands. */
export const takePendingSave = () => {
  if (saveTimer !== undefined) {
    clearTimeout(saveTimer)
    saveTimer = undefined
  }

  const save = pendingSave
  pendingSave = undefined

  return save
}

export const flushComposerSave = () => {
  const save = takePendingSave()

  if (!save || !api) {
    return
  }

  // A failed save is not worth interrupting typing for: the text is still in the box, and the next
  // keystroke queues another attempt.
  void api.chat.saveDraftText(save.id, save.text).catch(() => undefined)
}

/** Writes the box directly: a failed send puts the text back, bypassing the two-way binding. */
export const setComposer = (text: string) => {
  composer.value = text
  const state = active.value

  // A draft without a model has no row yet, so there is nothing to save the text against
  if (!state || (activeDraft.value && !state.session.model)) {
    return
  }

  const id = state.session.id
  pendingSave = { id, text }

  if (saveTimer !== undefined) {
    clearTimeout(saveTimer)
  }

  saveTimer = setTimeout(flushComposerSave, draftSaveDelayMs)
}

/** Two-way binding for the message box: reading gives the open conversation's unsent text. */
export const chatComposer = computed({
  get: () => composer.value,
  set: setComposer,
})
