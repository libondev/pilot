import type { ComarkPlugin, ParserOptions } from 'comark'
import html from 'comark/plugins/html'
import linkify from 'comark/plugins/linkify'
import security from 'comark/plugins/security'
import taskList from 'comark/plugins/task-list'
import { cjkEmphasis } from './cjk-emphasis.js'
import { fileProtocol } from './file-protocol.js'

// Comark's default security() leaves blockedTags empty, letting raw tags into the renderer DOM.
const blockedTags = ['script', 'style', 'iframe', 'object', 'embed', 'form', 'meta', 'link', 'base']

const markdownPlugins: ComarkPlugin[] = [
  linkify(),
  html(),
  taskList(),
  cjkEmphasis,
  fileProtocol,
  security({ blockedTags }),
]

export const markdownParserOptions: ParserOptions = {
  registerDefaultPlugins: false,
  headingIds: false,
  plugins: markdownPlugins,
}
