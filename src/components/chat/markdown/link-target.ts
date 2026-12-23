import type { WorkspaceRoot } from '../../../../shared/chat/chat.js'
import type { ConnectionId } from '../../../../shared/workspace/connections.js'
import { fileTargetOf, fileUrlOf } from './file-link.js'

/** What a markdown link opens: a file in the panel, or a page in Pilot's browser. */
type LinkTarget =
  | {
      kind: 'file'
      path: string
      connectionId?: ConnectionId
      line?: number
      column?: number
      href?: string
    }
  | { kind: 'url'; url: string; href: string }

/** A page Pilot's browser can show; anything else is not a target here. */
const pageUrlOf = (href: string): string => {
  if (!/^https?:/i.test(href)) {
    return ''
  }

  try {
    const url = new URL(href)

    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : ''
  } catch {
    return ''
  }
}

/** A link's target, null for an anchor, a mail address or any other scheme. */
export const linkTargetOf = (href: string, roots: readonly WorkspaceRoot[]): LinkTarget | null => {
  const url = pageUrlOf(href)

  if (url) {
    return { kind: 'url', url, href: url }
  }

  const file = fileTargetOf(href, roots)

  if (!file) {
    return null
  }

  const fileHref = fileUrlOf(file.path)

  return { kind: 'file', ...file, ...(fileHref ? { href: fileHref } : {}) }
}
