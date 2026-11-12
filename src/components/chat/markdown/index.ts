import type { Component } from 'vue'
import MarkdownPre from './MarkdownPre.vue'
import { cjkEmphasis } from './cjk-emphasis.js'

export const markdownComponents: Record<string, Component> = {
  pre: MarkdownPre,
}

export const markdownPlugins = [cjkEmphasis]
