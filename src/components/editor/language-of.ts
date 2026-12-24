import type { LanguageName } from './languages.js'
import { fileNameOf } from '../../../shared/core/file-name.js'

// An extension with no parser is shown as plain text: line numbers and folding still work
const LANGUAGES: Record<string, LanguageName> = {
  bash: 'shell',
  cjs: 'javascript',
  css: 'css',
  diff: 'diff',
  htm: 'html',
  html: 'html',
  js: 'javascript',
  json: 'json',
  jsonc: 'json',
  jsx: 'jsx',
  less: 'css',
  markdown: 'markdown',
  md: 'markdown',
  mdx: 'markdown',
  mjs: 'javascript',
  patch: 'diff',
  scss: 'css',
  sh: 'shell',
  toml: 'toml',
  ts: 'typescript',
  tsx: 'tsx',
  vue: 'html',
  yaml: 'yaml',
  yml: 'yaml',
  zsh: 'shell',
}

export const languageOfPath = (path: string): LanguageName | undefined => {
  const name = fileNameOf(path)
  const dot = name.lastIndexOf('.')

  return dot < 0 ? undefined : LANGUAGES[name.slice(dot + 1).toLowerCase()]
}
