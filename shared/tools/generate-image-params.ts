import { object, string } from 'zod'
import { isRecord } from '../core/guards.js'

/** What the model sends. Tool arguments are camelCase, like `maxChars`. */
export const generateImageParameters = object({
  prompt: string()
    .min(1)
    .describe('What the picture should show: subject, style, lighting and composition.'),
  aspectRatio: string().optional().describe('Optional frame, for example "1:1", "16:9" or "9:16".'),
  size: string()
    .regex(/^\d+(?:\.\d+)?[kK]$/)
    .optional()
    .describe('Optional resolution tier, for example "1K", "2K" or "4K".'),
})

export type GenerateImageParams = {
  prompt: string
  aspectRatio?: string
  size?: string
}

/**
 * Reads a stored call back; the snake_case spelling stays readable because stored calls are never
 * rewritten. Anything unreadable is undefined, so the caller names the problem instead of guessing.
 */
export const generateImageParamsOf = (input: string): GenerateImageParams | undefined => {
  let value: unknown

  try {
    value = JSON.parse(input)
  } catch {
    return undefined
  }

  if (!isRecord(value)) {
    return undefined
  }

  const legacy = value.aspectRatio === undefined && typeof value.aspect_ratio === 'string'
  const parsed = generateImageParameters.safeParse(
    legacy ? { ...value, aspectRatio: value.aspect_ratio } : value,
  )

  return parsed.success ? parsed.data : undefined
}
