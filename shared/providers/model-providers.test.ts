import { describe, expect, it } from 'vite-plus/test'
import { parseProviderDraft } from './model-providers.js'

const draft = (extra: Record<string, unknown> = {}) => ({
  name: 'Gateway',
  baseUrl: 'https://gateway.test/v1',
  protocol: 'openai-completions',
  auth: 'api-key',
  models: [{ id: 'image-model', type: 'image' }],
  ...extra,
})

describe('parseProviderDraft', () => {
  it('keeps the image API the provider names', () => {
    expect(parseProviderDraft(draft({ imageApi: 'openrouter-images' })).imageApi).toBe(
      'openrouter-images',
    )
  })

  it('leaves the image API absent so the runtime can apply its default', () => {
    expect(parseProviderDraft(draft()).imageApi).toBeUndefined()
  })

  it('refuses an image API it has no implementation for', () => {
    expect(() => parseProviderDraft(draft({ imageApi: 'google-images' }))).toThrow()
  })
})
