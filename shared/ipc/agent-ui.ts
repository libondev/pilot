/**
 * What the main process asks the page about its own interface, and what the page answers.
 *
 * The bridge that knows the components runs in the renderer, while the tool the model calls runs in
 * the main process, so every call is a round trip across this boundary.
 */

export type AgentUiMethod = 'snapshot' | 'query' | 'act'

/** One step of a run: a component, one of its actions, and the arguments it takes. */
export type AgentUiStep = {
  /** The component's ref, or the name a person reads for it. */
  ref: string
  action: string
  args?: unknown[]
}

/** Every option of the three methods in one shape; each method reads only the ones it knows. */
export type AgentUiInput = {
  /** snapshot: `false` leaves the choices out, for a page whose long lists would crowd out the rest. */
  items?: boolean
  /** query: a part of a name, a row or a choice. */
  text?: string
  /** query: one component, whose choices are then read. */
  within?: string
  /** query: the component kind, like `select`. */
  kind?: string
  /** act: the steps, run in order; the first that fails ends the run. */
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
