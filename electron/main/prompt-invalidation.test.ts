import { describe, expect, it } from 'vite-plus/test'
import { invalidatePromptInputs, onPromptInputsInvalidated } from './prompt-invalidation.js'

describe('prompt-invalidation', () => {
  it('passes changed setting keys to every listener', () => {
    const received: (readonly string[] | undefined)[] = []
    let legacy = 0

    onPromptInputsInvalidated((keys) => received.push(keys))
    onPromptInputsInvalidated((keys) => received.push(keys))
    onPromptInputsInvalidated(() => {
      legacy += 1
    })

    invalidatePromptInputs(['skills.files', 'instructions.files'])

    expect(received).toEqual([
      ['skills.files', 'instructions.files'],
      ['skills.files', 'instructions.files'],
    ])
    expect(legacy).toBe(1)
  })

  it('passes undefined when every prompt input is invalidated', () => {
    const received: (readonly string[] | undefined)[] = []

    onPromptInputsInvalidated((keys) => received.push(keys))
    invalidatePromptInputs()

    expect(received).toHaveLength(1)
    expect(received[0]).toBeUndefined()
  })
})
