/**
 * What a step may do alone, decided once and testable without a page.
 *
 * A press is allowed where the button sits inside `data-press-ok` — the page's promise that
 * pressing it changes nothing a person has to undo. A value may be written while the settings
 * page is open, where every control is a `v-model` the app already owns.
 *
 * A control marked `data-agent-confirm` answers to a person, so it is refused here rather than
 * approved silently; the sentence the mark carries is what the refusal reports back.
 */

export type StepPolicyInput = {
  action: string
  confirm?: string
  els?: (Element | undefined)[]
}

/** The one page a step may write in: its controls are the app's own `v-model`s. */
const writablePage = '#/settings'

export const stepIsAllowed = (step: StepPolicyInput, hash: string) => {
  if (step.confirm) {
    return false
  }

  if (step.action === 'press') {
    // A hidden hint is out of the snapshot, but a press with no name resolves against the live
    // DOM and could still land on it: only an explicit mark makes a button pressable, and a
    // hidden one stays out of reach even when it carries the mark.
    const button = step.els?.[1]

    return Boolean(button?.closest('[data-press-ok]')) && !button?.closest('[data-agent-hidden]')
  }

  return step.action === 'setValue' && hash.startsWith(writablePage)
}
