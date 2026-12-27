import { useBuiltinCopy } from '../settings/use-workspace-resource-list.js'

/** A builtin squad's name and description are UI copy; the file's text is the model-facing one. */
export const useSquadCopy = () => useBuiltinCopy('chat.builtinSquads')
