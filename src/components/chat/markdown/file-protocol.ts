import type { ComarkPlugin, MarkdownExitPlugin } from 'comark'

const fileUrlPattern = /^file:\/\//i

/**
 * markdown-exit blocks `file:` by default; allow `file://` URLs through so `MarkdownLink`
 * can open them in Pilot's preview panel while keeping `javascript:`, `vbscript:` and `data:` blocked.
 */
const plugin: MarkdownExitPlugin = (md) => {
  const previous = md.validateLink.bind(md)

  md.validateLink = (url: string) => fileUrlPattern.test(url.trim()) || previous(url)
}

export const fileProtocol: ComarkPlugin = {
  name: 'file-protocol',
  markdownItPlugins: [plugin],
}
