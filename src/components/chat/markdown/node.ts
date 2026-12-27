export type MarkdownNode = [string, Record<string, unknown>, ...unknown[]]

export const nodeText = (node: unknown): string => {
  if (typeof node === 'string') {
    return node
  }

  if (!Array.isArray(node)) {
    return ''
  }

  if (node.length === 3) {
    return nodeText(node[2])
  }

  let text = ''

  for (let i = 2; i < node.length; i += 1) {
    text += nodeText(node[i])
  }

  return text
}
