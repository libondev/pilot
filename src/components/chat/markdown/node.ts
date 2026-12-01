export type MarkdownNode = [string, Record<string, unknown>, ...unknown[]]

export const nodeText = (node: unknown): string => {
  if (typeof node === 'string') {
    return node
  }

  if (Array.isArray(node)) {
    return node.slice(2).map(nodeText).join('')
  }

  return ''
}
