import { z } from 'zod'

/** What a stored approval rule does when its scope matches again. */
export type ApprovalAction = 'allow' | 'deny'

/**
 * One "always" answer, stored in settings: the tool it named, the scope it covered — a normalized
 * command for `bash`, a directory for the path tools, an empty string for a whole tool — and what
 * the user chose. A call that matches no rule falls back to the mode and the tool defaults.
 */
export type ApprovalRule = {
  tool: string
  arg: string
  action: ApprovalAction
}

const ruleSchema = z.object({
  tool: z.string().min(1),
  arg: z.string(),
  action: z.enum(['allow', 'deny']),
})

/** A stored list can be hand-edited or written by another build, so a bad rule is dropped, not kept. */
export const parseApprovalRules = (value: unknown): ApprovalRule[] => {
  if (!Array.isArray(value)) {
    return []
  }

  const seen = new Set<string>()
  const rules: ApprovalRule[] = []

  for (const item of value) {
    const parsed = ruleSchema.safeParse(item)

    if (!parsed.success) {
      continue
    }

    const key = `${parsed.data.tool}\n${parsed.data.arg}`

    if (seen.has(key)) {
      continue
    }

    seen.add(key)
    rules.push(parsed.data)
  }

  return rules
}

export const approvalRulesCodec = z.codec(z.array(z.any()), z.array(ruleSchema), {
  decode: parseApprovalRules,
  // Copied, so an array read out of reactive state never hands a proxy to the IPC clone
  encode: (value) => value.map((rule) => ({ ...rule })),
})

/** Adds one rule, replacing any earlier rule for the same scope. */
export const withApprovalRule = (rules: ApprovalRule[], rule: ApprovalRule): ApprovalRule[] => [
  ...rules.filter((entry) => entry.tool !== rule.tool || entry.arg !== rule.arg),
  rule,
]
