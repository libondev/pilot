import type { ChatThinkingLevel } from '../chat/chat.js'
import type { ThinkingLevelAliases } from './model-provider-schema.js'

/** Thinking config declared on a model, attached to the pi model object it was built from. */
export type ModelThinkingMeta = {
  levels: readonly ChatThinkingLevel[]
  aliases?: ThinkingLevelAliases
  defaultLevel?: ChatThinkingLevel
}

const metas = new WeakMap<object, ModelThinkingMeta>()

export const setModelThinkingMeta = (model: object, meta: ModelThinkingMeta): void => {
  metas.set(model, meta)
}

export const modelThinkingMeta = (model: object): ModelThinkingMeta | undefined => metas.get(model)
