import type { Component } from 'vue'
import MarkdownCode from './MarkdownCode.vue'
import MarkdownImage from './MarkdownImage.vue'
import MarkdownLink from './MarkdownLink.vue'
import MarkdownPre from './MarkdownPre.vue'

export const markdownComponents: Record<string, Component> = {
  code: MarkdownCode,
  pre: MarkdownPre,
  img: MarkdownImage,
  a: MarkdownLink,
}
