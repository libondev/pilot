import type { ChatSubagentSummary } from '../../../shared/chat/chat.js'

export type SubagentStatus = 'running' | 'waiting' | 'interrupted' | 'error' | 'done'

/** Live pause and run state win over the last run's recorded outcome. */
export const subagentStatusOf = (item: ChatSubagentSummary): SubagentStatus => {
  if (item.waiting) {
    return 'waiting'
  }

  if (item.running) {
    return 'running'
  }

  if (item.runStatus === 'error') {
    return 'error'
  }

  if (item.runStatus === 'interrupted') {
    return 'interrupted'
  }

  return 'done'
}
