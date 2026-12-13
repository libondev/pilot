import type { WorkspaceRoot } from '../../../../shared/chat/chat.js'
import { filePathOfUrl, fileUrlOf, linkFilePath, withoutLocation } from './file-link.js'

/** What a markdown link opens: a file in the panel, or a page in Pilot's browser. */
type LinkTarget =
  | { kind: 'file'; path: string; href?: string }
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

/** A link's target, null for an anchor, a mail address or any other scheme. A file comes before a
 * page, because a drive letter looks like a scheme. */
export const linkTargetOf = (href: string, roots: readonly WorkspaceRoot[]): LinkTarget | null => {
  const address = filePathOfUrl(href)
  const path = address ? withoutLocation(address) : linkFilePath(href, roots)

  if (path) {
    const fileHref = fileUrlOf(path)

    return fileHref ? { kind: 'file', path, href: fileHref } : { kind: 'file', path }
  }

  const url = pageUrlOf(href)

  return url ? { kind: 'url', url, href: url } : null
}
