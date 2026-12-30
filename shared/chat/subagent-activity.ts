export type SubagentActivityKind =
  | 'turn'
  | 'task'
  | 'dispatch'
  | 'update'
  | 'result'
  | 'error'
  | 'aborted'
  | 'note'

type SubagentActivityStatus =
  | 'pending'
  | 'running'
  | 'waiting'
  | 'completed'
  | 'error'
  | 'interrupted'

type SubagentActivityLaneRole = 'user' | 'orchestrator' | 'agent'

export type SubagentActivityLane = {
  id: string
  label: string
  role: SubagentActivityLaneRole
}

export type SubagentActivity = {
  id: string
  laneId: string
  /** Persisted child subagent session id this activity belongs to, when one exists. */
  sessionId?: string
  kind: SubagentActivityKind
  /** The author's lane when the activity is delivered onto another lane; absent means it is `laneId`. */
  authorLaneId?: string
  /** Plain text shown when the activity is selected. */
  text: string
  /** Files a completed delivery reported changing; only present on a redacted delivery. */
  files?: readonly string[]
  startedAt: string
  /** Absent for a point event sized to the next activity, or for an open span while `open` is set. */
  endedAt?: string
  /** A run still in flight: with no `endedAt`, the view stretches it to now. */
  open?: boolean
  status?: SubagentActivityStatus
  /** Short source label, such as a child session's title. */
  title?: string
  /** Causal activity id; draws the handoff line from it to this one. */
  from?: string
  /** Who the activity addresses, as lane ids. */
  targetLaneIds?: readonly string[]
  /** A squad board post with no named recipient. */
  broadcast?: boolean
  /** Squad board sequence number. */
  seq?: number
}

export type SubagentTimeline = {
  lanes: readonly SubagentActivityLane[]
  activities: readonly SubagentActivity[]
}
