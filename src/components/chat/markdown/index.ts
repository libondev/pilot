import type { Component } from 'vue'
import MarkdownPre from './MarkdownPre.vue'

export const markdownComponents: Record<string, Component> = {
  pre: MarkdownPre,
}
