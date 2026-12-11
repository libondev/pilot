import { describe, expect, it } from 'vite-plus/test'
import { stepIsAllowed } from './agent-policy.js'

class FakeElement {
  constructor(
    private readonly marked: boolean,
    private readonly parent?: FakeElement,
  ) {}

  closest(selector: string): FakeElement | null {
    if (selector === '[data-press-ok]' && this.marked) {
      return this
    }

    return this.parent?.closest(selector) ?? null
  }
}

const asElement = (element: FakeElement) => element as unknown as Element

describe('stepIsAllowed', () => {
  it('refuses a confirmed step even when its element is marked', () => {
    const el = asElement(new FakeElement(true))

    expect(stepIsAllowed({ action: 'setValue', confirm: 'Needs a person', els: [el] }, '#/')).toBe(
      false,
    )
    expect(stepIsAllowed({ action: 'press', confirm: 'Needs a person', els: [el, el] }, '#/')).toBe(
      false,
    )
  })

  it('allows a marked setValue outside settings when the mark is on an ancestor', () => {
    const marked = new FakeElement(true)
    const control = asElement(new FakeElement(false, marked))

    expect(stepIsAllowed({ action: 'setValue', els: [control] }, '#/')).toBe(true)
  })

  it('allows setValue on the settings page without a mark', () => {
    const control = asElement(new FakeElement(false))

    expect(stepIsAllowed({ action: 'setValue', els: [control] }, '#/settings')).toBe(true)
  })

  it('refuses an unmarked setValue outside settings', () => {
    const control = asElement(new FakeElement(false))

    expect(stepIsAllowed({ action: 'setValue', els: [control] }, '#/')).toBe(false)
    expect(stepIsAllowed({ action: 'setValue', els: [control] }, '#/sessions/1')).toBe(false)
  })

  it('reads the component element before a marked choice', () => {
    const markedChoice = asElement(new FakeElement(true))
    const unmarkedControl = asElement(new FakeElement(false))

    expect(stepIsAllowed({ action: 'setValue', els: [unmarkedControl, markedChoice] }, '#/')).toBe(
      false,
    )
  })

  it('refuses a marked setValue inside a hidden region', () => {
    const hidden = new FakeElement(false)
    class HiddenControl extends FakeElement {
      override closest(selector: string): FakeElement | null {
        return selector === '[data-agent-hidden]' ? hidden : super.closest(selector)
      }
    }

    expect(
      stepIsAllowed({ action: 'setValue', els: [asElement(new HiddenControl(true))] }, '#/'),
    ).toBe(false)
  })

  it('keeps press limited to its marked button', () => {
    const marked = asElement(new FakeElement(true))
    const unmarked = asElement(new FakeElement(false))

    expect(stepIsAllowed({ action: 'press', els: [unmarked, marked] }, '#/')).toBe(true)
    expect(stepIsAllowed({ action: 'press', els: [marked, unmarked] }, '#/')).toBe(false)
  })

  it('refuses actions other than press and setValue', () => {
    const marked = asElement(new FakeElement(true))

    expect(stepIsAllowed({ action: 'toggle', els: [marked] }, '#/settings')).toBe(false)
  })

  it('refuses setValue inside hidden or secret regions even on settings', () => {
    const marker = new FakeElement(false)
    class RestrictedControl extends FakeElement {
      constructor(private readonly attr: string) {
        super(true)
      }

      override closest(selector: string): FakeElement | null {
        return selector === this.attr ? marker : super.closest(selector)
      }
    }

    expect(
      stepIsAllowed(
        { action: 'setValue', els: [asElement(new RestrictedControl('[data-agent-hidden]'))] },
        '#/settings',
      ),
    ).toBe(false)
    expect(
      stepIsAllowed(
        { action: 'setValue', els: [asElement(new RestrictedControl('[data-agent-secret]'))] },
        '#/settings',
      ),
    ).toBe(false)
  })
})
