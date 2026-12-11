import type { AgentUiCall } from '../../shared/ipc/agent-ui.js'
import { createAgent } from 'pxd/agent'
import { messageOf } from '../../shared/core/guards.js'
import { stepIsAllowed } from './agent-policy.js'
import { electronApi as api } from './electron-api.js'

/** The page's end of `pilot_ui`; `stepIsAllowed` decides what a step may do alone. */

const answer = async (agent: ReturnType<typeof createAgent>, call: AgentUiCall) => {
  switch (call.method) {
    case 'act':
      return agent.act({ steps: call.input.steps ?? [], timeout: call.input.timeout })

    case 'query':
      return agent.query({
        text: call.input.text,
        within: call.input.within,
        kind: call.input.kind,
      })

    default:
      return agent.snapshot({ items: call.input.items })
  }
}

export const startAgentBridge = () => {
  if (!api) {
    return
  }

  const bridge = api
  const agent = createAgent({ allow: (step) => stepIsAllowed(step, location.hash) })

  bridge.ui.onCall(async (call) => {
    try {
      bridge.ui.reply({ id: call.id, ok: true, data: await answer(agent, call) })
    } catch (error) {
      bridge.ui.reply({
        id: call.id,
        ok: false,
        error: messageOf(error),
      })
    }
  })
}
