export type MarkdownNode = [string, Record<string, unknown>, ...unknown[]]

export const nodeText = (node: unknown): string =>
  typeof node === 'string' ? node : Array.isArray(node) ? node.slice(2).map(nodeText).join('') : ''
