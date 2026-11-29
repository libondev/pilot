import type { Component } from 'vue'
import { cjkEmphasis } from './cjk-emphasis.js'
import MarkdownImage from './MarkdownImage.vue'
import MarkdownLink from './MarkdownLink.vue'
import MarkdownPre from './MarkdownPre.vue'

export const markdownComponents: Record<string, Component> = {
  pre: MarkdownPre,
  img: MarkdownImage,
  a: MarkdownLink,
}

export const markdownPlugins = [cjkEmphasis]
