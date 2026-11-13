import type { Component } from 'vue'
import MarkdownImage from './MarkdownImage.vue'
import MarkdownPre from './MarkdownPre.vue'
import { cjkEmphasis } from './cjk-emphasis.js'

export const markdownComponents: Record<string, Component> = {
  pre: MarkdownPre,
  img: MarkdownImage,
}

export const markdownPlugins = [cjkEmphasis]
