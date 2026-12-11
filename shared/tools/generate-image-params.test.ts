import { describe, expect, it } from 'vite-plus/test'
import { generateImageParamsOf } from './generate-image-params.js'

describe('generateImageParamsOf', () => {
  it('reads the arguments a call was stored with', () => {
    expect(
      generateImageParamsOf(
        JSON.stringify({
          prompt: 'a cat',
          images: ['assets/cat.png'],
          aspectRatio: '16:9',
          size: '2K',
        }),
      ),
    ).toEqual({ prompt: 'a cat', images: ['assets/cat.png'], aspectRatio: '16:9', size: '2K' })
  })

  it('refuses what cannot be re-run', () => {
    expect(generateImageParamsOf('not json')).toBeUndefined()
    expect(generateImageParamsOf(JSON.stringify({ prompt: '' }))).toBeUndefined()
    expect(generateImageParamsOf(JSON.stringify({ aspectRatio: '1:1' }))).toBeUndefined()
    expect(generateImageParamsOf(JSON.stringify({ prompt: 'a cat', images: [''] }))).toBeUndefined()
  })
})
