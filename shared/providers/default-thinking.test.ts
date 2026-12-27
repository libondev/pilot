import { describe, expect, it } from 'vite-plus/test'
import { thinkingDeclarationOf } from './default-thinking.js'

const defaultThinkingLevelOf = (entry: unknown) => thinkingDeclarationOf(entry)?.defaultLevel
const thinkingLevelsOf = (entry: unknown) => thinkingDeclarationOf(entry)?.levels ?? []

describe('thinkingDeclarationOf defaultLevel', () => {
  it('reads OpenRouter reasoning.default_effort', () => {
    expect(
      defaultThinkingLevelOf({
        id: 'stealth/tinsel-alpha',
        reasoning: {
          mandatory: true,
          supported_efforts: ['max'],
          default_effort: 'max',
        },
      }),
    ).toBe('max')
  })

  it('reads the models.dev shape below capabilities.reasoning.default', () => {
    expect(
      defaultThinkingLevelOf({
        id: 'kimi-k3.1-pro',
        capabilities: { reasoning: { supported: true, default: { type: 'effort', value: 'max' } } },
      }),
    ).toBe('max')
  })

  it('reads the flat effort.default_level DeepSeek sends', () => {
    expect(
      defaultThinkingLevelOf({
        id: 'deepseek-flash',
        effort: { supported_levels: ['low', 'high', 'max'], default_level: 'high' },
      }),
    ).toBe('high')
  })

  it('maps the endpoints own none onto off', () => {
    expect(defaultThinkingLevelOf({ reasoning: { default_effort: 'none' } })).toBe('off')
  })

  it('keeps a level outside the scale out of the request', () => {
    expect(defaultThinkingLevelOf({ reasoning: { default_effort: 'turbo' } })).toBeUndefined()
    expect(defaultThinkingLevelOf({ effort: { default_level: 3 } })).toBeUndefined()
  })

  it('reads a default of another kind as no level at all', () => {
    expect(
      defaultThinkingLevelOf({
        capabilities: { reasoning: { default: { type: 'budget', value: '4096' } } },
      }),
    ).toBeUndefined()
  })

  it('stays undefined when the listing says nothing about thinking', () => {
    expect(defaultThinkingLevelOf({ id: 'gpt-5', reasoning: true })).toBeUndefined()
    expect(
      defaultThinkingLevelOf({ id: 'gpt-5', capabilities: { reasoning: { supported: true } } }),
    ).toBeUndefined()
    expect(defaultThinkingLevelOf({ id: 'gemini-4-neon' })).toBeUndefined()
    expect(defaultThinkingLevelOf(undefined)).toBeUndefined()
    expect(defaultThinkingLevelOf('model-id')).toBeUndefined()
  })

  it('reports a mandatory model without a default as unknown rather than inventing one', () => {
    expect(defaultThinkingLevelOf({ reasoning: { mandatory: true } })).toBeUndefined()
  })
})

describe('thinkingLevelsOf', () => {
  it('reads the stops OpenRouter declares, in scale order', () => {
    expect(
      thinkingLevelsOf({
        reasoning: { supported_efforts: ['max', 'xhigh', 'high', 'medium', 'low', 'none'] },
      }),
    ).toEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
  })

  it('reads the stops OpenCode declares and adds off only for a toggle', () => {
    expect(
      thinkingLevelsOf({ capabilities: { reasoning: { effort: ['low', 'high', 'max'] } } }),
    ).toEqual(['low', 'high', 'max'])
    expect(
      thinkingLevelsOf({
        capabilities: { reasoning: { effort: ['low', 'high'], toggle: true } },
      }),
    ).toEqual(['off', 'low', 'high'])
  })

  it('reads the stops DeepSeek declares', () => {
    expect(thinkingLevelsOf({ effort: { supported_levels: ['low', 'high', 'max'] } })).toEqual([
      'low',
      'high',
      'max',
    ])
  })

  it('stays empty when the listing declares none', () => {
    expect(thinkingLevelsOf({ reasoning: true })).toEqual([])
    expect(thinkingLevelsOf({ id: 'plain' })).toEqual([])
    expect(thinkingLevelsOf(undefined)).toEqual([])
  })
})

describe('defaultEnabled', () => {
  it('does not send a level the endpoint says it does not use by default', () => {
    expect(
      defaultThinkingLevelOf({
        reasoning: { mandatory: true, default_enabled: false, default_effort: 'medium' },
      }),
    ).toBeUndefined()
  })

  it('still reads the level when the endpoint leaves default_enabled out', () => {
    expect(defaultThinkingLevelOf({ reasoning: { default_effort: 'high' } })).toBe('high')
  })
})
