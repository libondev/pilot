import { useBuiltinCopy } from '../settings/use-workspace-resource-list.js'

/** A builtin agent's name and description are UI copy; the file's name is the model-facing one. */
export const useAgentCopy = () => useBuiltinCopy('chat.builtinAgents')
