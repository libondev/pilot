import type { Extension } from '@codemirror/state'
import { json } from '@codemirror/lang-json'
import { StreamLanguage } from '@codemirror/language'

export type LanguageName =
  | 'css'
  | 'diff'
  | 'html'
  | 'javascript'
  | 'jsx'
  | 'json'
  | 'markdown'
  | 'shell'
  | 'toml'
  | 'tsx'
  | 'typescript'
  | 'vue'
  | 'yaml'

/** A parser the editor knows how to install; the caller names one instead of wiring a grammar. */
export const languages: Record<LanguageName, () => Extension | Promise<Extension>> = {
  css: () => import('@codemirror/lang-css').then((module) => module.css()),
  diff: () =>
    import('@codemirror/legacy-modes/mode/diff').then((module) =>
      StreamLanguage.define(module.diff),
    ),
  html: () =>
    import('@codemirror/lang-html').then((module) => module.html({ selfClosingTags: true })),
  javascript: () => import('@codemirror/lang-javascript').then((module) => module.javascript()),
  jsx: () =>
    import('@codemirror/lang-javascript').then((module) => module.javascript({ jsx: true })),
  json: () => json(),
  markdown: () => import('./markdown.js').then((module) => module.markdownSupport()),
  shell: () =>
    import('@codemirror/legacy-modes/mode/shell').then((module) =>
      StreamLanguage.define(module.shell),
    ),
  toml: () =>
    import('@codemirror/legacy-modes/mode/toml').then((module) =>
      StreamLanguage.define(module.toml),
    ),
  tsx: () =>
    import('@codemirror/lang-javascript').then((module) =>
      module.javascript({ jsx: true, typescript: true }),
    ),
  typescript: () =>
    import('@codemirror/lang-javascript').then((module) => module.javascript({ typescript: true })),
  vue: () => import('@codemirror/lang-vue').then((module) => module.vue()),
  yaml: () => import('@codemirror/lang-yaml').then((module) => module.yaml()),
}
