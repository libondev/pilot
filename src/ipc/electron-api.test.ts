import { describe, expect, it } from 'vite-plus/test'
import { reactive, ref } from 'vue'
import { wrapElectronApi } from './electron-api.js'

describe('wrapElectronApi', () => {
  it('unwraps Vue proxies before arguments cross contextBridge', () => {
    const received: unknown[][] = []
    // Simulates Electron's contextBridge cloning every argument before the preload runs
    const bridge = Object.freeze({
      chat: Object.freeze({
        saveDraft: (...args: unknown[]) => {
          received.push(args.map((arg) => structuredClone(arg)))
        },
      }),
    })

    const api = wrapElectronApi(bridge)
    const state = ref({
      session: {
        id: 's1',
        model: { providerId: 'openai', modelId: 'gpt-5' },
      },
    })

    expect(() =>
      api.chat.saveDraft('s1', '<p>hi</p>', 'c1', null, state.value.session.model),
    ).not.toThrow()
    expect(received).toEqual([
      ['s1', '<p>hi</p>', 'c1', null, { providerId: 'openai', modelId: 'gpt-5' }],
    ])
  })

  it('leaves callbacks and non-plain objects untouched while unwrapping reactive payloads', () => {
    const callbacks: unknown[] = []
    const dates: unknown[] = []
    const payloads: unknown[] = []

    const bridge = Object.freeze({
      onEvent: (cb: () => void) => callbacks.push(cb),
      sendDate: (value: Date) => dates.push(value),
      update: (payload: unknown) => payloads.push(structuredClone(payload)),
    })

    const api = wrapElectronApi(bridge)
    const cb = () => undefined
    const date = new Date()
    const draft = reactive({ items: [{ name: 'a' }] })

    api.onEvent(cb)
    api.sendDate(date)
    api.update(draft)

    expect(callbacks[0]).toBe(cb)
    expect(dates[0]).toBe(date)
    expect(payloads[0]).toEqual({ items: [{ name: 'a' }] })
  })
})
