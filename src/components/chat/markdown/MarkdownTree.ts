import type { MarkdownDocument, Node } from 'comark'
import { getChildKeys } from 'comark/effects'
import { toNativeAttributes } from 'comark/utils'
import { defineComponent, h, type Component, type PropType, type VNodeChild } from 'vue'

const renderNode = (
  node: Node,
  components: Record<string, Component>,
  key: string | undefined,
  parentTag: string | undefined,
): VNodeChild => {
  if (typeof node === 'string') {
    return node
  }

  if (!Array.isArray(node)) {
    return null
  }

  const tag = node[0]

  if (typeof tag !== 'string' || !tag) {
    return null
  }

  const rawProps = node[1] ?? {}
  const children = node.slice(2) as Node[]
  const custom = parentTag === 'pre' ? undefined : components[tag]
  const props: Record<string, unknown> = {}

  for (const name in rawProps) {
    if (name === '$') {
      continue
    }

    if (name === 'className') {
      props.class = rawProps[name]
    } else {
      props[name] = rawProps[name]
    }
  }

  const finalProps = custom ? props : toNativeAttributes(tag, node, props)

  if (custom && tag === 'pre') {
    finalProps.__node = node
  }

  if (key !== undefined) {
    finalProps.key = key
  }

  if (!children.length) {
    return custom ? h(custom, finalProps) : h(tag, finalProps)
  }

  const childKeys = getChildKeys(children)
  const rendered: VNodeChild[] = []

  for (let i = 0; i < children.length; i += 1) {
    const child = children[i]

    if (child === undefined || child === null) {
      continue
    }

    const vnode = renderNode(child, components, childKeys[i], tag)

    if (vnode !== null) {
      rendered.push(vnode)
    }
  }

  if (custom) {
    return rendered.length
      ? h(custom, finalProps, { default: () => rendered })
      : h(custom, finalProps)
  }

  return h(tag, finalProps, rendered)
}

/** Synchronous renderer for pre-parsed Comark ASTs, avoiding @comark/vue's async setup fallback flash. */
export const MarkdownTree = defineComponent({
  name: 'MarkdownTree',
  props: {
    value: {
      type: Object as PropType<MarkdownDocument>,
      required: true,
    },
    components: {
      type: Object as PropType<Record<string, Component>>,
      default: () => ({}),
    },
  },
  setup(props) {
    return () => {
      const nodes = props.value.nodes ?? []
      const keys = getChildKeys(nodes)
      const children: VNodeChild[] = []

      for (let i = 0; i < nodes.length; i += 1) {
        const vnode = renderNode(nodes[i]!, props.components, keys[i], undefined)

        if (vnode !== null) {
          children.push(vnode)
        }
      }

      return h('div', { class: 'comark-content' }, children)
    }
  },
})
