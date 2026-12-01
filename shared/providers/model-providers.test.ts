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

  it('lower-cases and dedupes the pixel sizes an image model declares', () => {
    const parsed = parseProviderDraft(
      draft({
        models: [
          { id: 'image-model', type: 'image', imageSizes: ['1536x1024', '1024x1024', '1536X1024'] },
        ],
      }),
    )

    expect(parsed.models[0]?.imageSizes).toEqual(['1536x1024', '1024x1024'])
  })

  it('refuses an image size that is not width by height', () => {
    expect(() =>
      parseProviderDraft(
        draft({ models: [{ id: 'image-model', type: 'image', imageSizes: ['wide'] }] }),
      ),
    ).toThrow()
  })
})
