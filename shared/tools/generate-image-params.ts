import { array, object, string } from 'zod'
import { maxChatImages } from '../chat/chat.js'
import { isRecord } from '../core/guards.js'

/** What the model sends. Tool arguments are camelCase, like `maxChars`. */
export const generateImageParameters = object({
  prompt: string()
    .min(1)
    .describe('What the picture should show: subject, style, lighting and composition.'),
  images: array(string().trim().min(1))
    .max(maxChatImages)
    .optional()
    .describe(
      'Optional local image file paths (workspace-relative or absolute) to edit or use as visual references.',
    ),
  aspectRatio: string().optional().describe('Optional frame, for example "1:1", "16:9" or "9:16".'),
  size: string()
    .regex(/^\d+(?:\.\d+)?[kK]$/)
    .optional()
    .describe('Optional resolution tier, for example "1K", "2K" or "4K".'),
})

type GenerateImageParams = {
  prompt: string
  images?: string[]
  aspectRatio?: string
  size?: string
}

/**
 * Reads a stored call back. Anything unreadable is undefined, so the caller names the problem instead
 * of guessing.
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

  const parsed = generateImageParameters.safeParse(value)

  return parsed.success ? parsed.data : undefined
}
