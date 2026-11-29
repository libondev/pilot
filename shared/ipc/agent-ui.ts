/**
 * What the main process asks the page about its own interface; the bridge that knows the components
 * runs in the renderer, so every call is a round trip.
 */

export type AgentUiMethod = 'snapshot' | 'query' | 'act'

/** One step of a run: a component, its action and the arguments. */
export type AgentUiStep = {
  /** The component's ref, or the name a person reads for it. */
  ref: string
  action: string
  args?: unknown[]
}

/** Every option of the three methods in one shape; each reads only the ones it knows. */
export type AgentUiInput = {
  /** snapshot: `false` omits the choices, which a page with long lists cannot afford. */
  items?: boolean
  /** query: part of a name, a row or a choice. */
  text?: string
  /** query: read this component's choices. */
  within?: string
  /** query: the component kind, like `select`. */
  kind?: string
  /** act: run in order; the first failing step ends the run. */
  steps?: AgentUiStep[]
  /** act: how long the whole run may take. */
  timeout?: number
}

export type AgentUiCall = {
  /** Ties the answer to the call still waiting for it. */
  id: string
  method: AgentUiMethod
  input: AgentUiInput
}

export type AgentUiReply =
  | { id: string; ok: true; data: unknown }
  | { id: string; ok: false; error: string }
