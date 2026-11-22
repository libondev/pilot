/** The three approval modes Pilot stores for tool calls; one list for settings, UI and hooks. */
export const approvalModes = ['partial', 'ask', 'allow'] as const

export type ApprovalMode = (typeof approvalModes)[number]

export const defaultApprovalMode: ApprovalMode = 'partial'

export const isApprovalMode = (value: unknown): value is ApprovalMode =>
  typeof value === 'string' && (approvalModes as readonly string[]).includes(value)
