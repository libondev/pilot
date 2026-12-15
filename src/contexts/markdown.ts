import type { InjectionKey, Ref } from 'vue'
import { inject, provide, shallowRef } from 'vue'

// Symbol.for survives a hot update, so provide and inject still resolve to the same symbol.
const MARKDOWN_STREAMING = Symbol.for('fe.markdown.streaming') as InjectionKey<Ref<boolean>>

/** Read by the parts that fetch something: a source still being written is not a broken one. */
export const provideMarkdownStreaming = (streaming: Ref<boolean>) => {
  provide(MARKDOWN_STREAMING, streaming)
}

// Absent outside a streaming reply, which is the same as "nothing is being written"
const notStreaming = shallowRef(false)

export const useMarkdownStreaming = () => inject(MARKDOWN_STREAMING, notStreaming)
