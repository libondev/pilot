import { describe, expect, it } from 'vite-plus/test'
import { cleanTitle, instruction, isThinTitlePrompt, retryInstruction } from './chat-title.js'

describe('cleanTitle', () => {
  it('drops the wrappers a model adds', () => {
    expect(cleanTitle('"Fix the login redirect."')).toBe('Fix the login redirect')
    expect(cleanTitle('```\nFix the login redirect\n```')).toBe('Fix the login redirect')
    expect(cleanTitle('Title: 修复登录跳转\n')).toBe('修复登录跳转')
    expect(cleanTitle('## **Update README**')).toBe('Update README')
  })

  it('takes the first line that is not a fence', () => {
    expect(cleanTitle('\n\n**Fix tests**\nA second line')).toBe('Fix tests')
  })

  it('strips trailing punctuation and quotes', () => {
    expect(cleanTitle('「优化搜索性能」')).toBe('优化搜索性能')
    expect(cleanTitle("Don't break the cache…")).toBe("Don't break the cache")
  })

  it('caps a long title at 24 characters', () => {
    expect(Array.from(cleanTitle('a'.repeat(60)))).toHaveLength(24)
  })

  it('returns nothing when the reply carries no words', () => {
    expect(cleanTitle('```\n```')).toBe('')
    expect(cleanTitle('...')).toBe('')
    expect(cleanTitle('')).toBe('')
  })
})

describe('isThinTitlePrompt', () => {
  it('waits for the reply when the prompt cannot name a task', () => {
    expect(isThinTitlePrompt('')).toBe(true)
    expect(isThinTitlePrompt('你好')).toBe(true)
    expect(isThinTitlePrompt('hi')).toBe(true)
    expect(isThinTitlePrompt('fix bug')).toBe(true)
  })

  it('titles a prompt that already names the task', () => {
    expect(isThinTitlePrompt('Fix the login redirect')).toBe(false)
    expect(isThinTitlePrompt('修复登录跳转问题')).toBe(false)
    expect(isThinTitlePrompt('搜索性能优化')).toBe(false)
  })
})

describe('title prompts', () => {
  it('corrects typos in the request while keeping names as written', () => {
    expect(instruction).toContain('typos')
    expect(instruction).toContain('wrong homophones')
    expect(instruction).toContain('context makes the intended word clear')
    expect(instruction).toContain('Keep proper nouns')
    expect(instruction).toContain('Do not mention or explain a correction')
    expect(instruction).toMatch(/draft title is an offline cut/i)
  })

  it('asks the retry for corrected words too', () => {
    expect(retryInstruction).toContain('Fix typos')
    expect(retryInstruction).toContain('keep names as written')
  })
})
