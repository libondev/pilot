import type { Extension } from '@codemirror/state'
import { json } from '@codemirror/lang-json'

export type LanguageName =
  | 'css'
  | 'html'
  | 'javascript'
  | 'jsx'
  | 'json'
  | 'markdown'
  | 'tsx'
  | 'typescript'

/** A parser the editor knows how to install; the caller names one instead of wiring a grammar. */
export const languages: Record<LanguageName, () => Extension | Promise<Extension>> = {
  css: () => import('@codemirror/lang-css').then((module) => module.css()),
  html: () => import('@codemirror/lang-html').then((module) => module.html()),
  javascript: () => import('@codemirror/lang-javascript').then((module) => module.javascript()),
  jsx: () =>
    import('@codemirror/lang-javascript').then((module) => module.javascript({ jsx: true })),
  json: () => json(),
  markdown: () => import('@codemirror/lang-markdown').then((module) => module.markdown()),
  tsx: () =>
    import('@codemirror/lang-javascript').then((module) =>
      module.javascript({ jsx: true, typescript: true }),
    ),
  typescript: () =>
    import('@codemirror/lang-javascript').then((module) => module.javascript({ typescript: true })),
}
