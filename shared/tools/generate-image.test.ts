import { describe, expect, it } from 'vite-plus/test'
import { generateImageName, generateImagePromptOf, pictureToolOf } from './generate-image.js'

describe('pictureToolOf', () => {
  it('marks generate_image as an answer that can be redrawn', () => {
    expect(pictureToolOf(generateImageName)).toEqual({ answer: true, redraw: true })
  })

  it('says nothing about a tool that is a step', () => {
    expect(pictureToolOf('bash')).toBeUndefined()
  })
})

describe('generateImagePromptOf', () => {
  it('reads the prompt a stored call carried', () => {
    expect(generateImagePromptOf(JSON.stringify({ prompt: 'a cat', size: '2K' }))).toBe('a cat')
  })

  it('has nothing for a row that cannot be read', () => {
    expect(generateImagePromptOf('not json')).toBe('')
    expect(generateImagePromptOf(JSON.stringify({ size: '2K' }))).toBe('')
  })
})
