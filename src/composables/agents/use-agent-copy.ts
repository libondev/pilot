import type { AgentRow } from '../../../shared/agents/profile.js'

/** A builtin agent's name and description are UI copy; the file's name is the model-facing one. */
export const useAgentCopy = () => {
  const i18n = useI18n()

  const keyOf = (row: AgentRow, field: 'name' | 'description') =>
    `chat.builtinAgents.${row.id}.${field}`

  const nameOf = (row: AgentRow) => {
    const key = keyOf(row, 'name')

    return row.source === 'builtin' && i18n.te(key) ? i18n.t(key) : row.name
  }

  const descriptionOf = (row: AgentRow) => {
    const key = keyOf(row, 'description')

    return row.source === 'builtin' && i18n.te(key) ? i18n.t(key) : row.description
  }

  return { nameOf, descriptionOf }
}
