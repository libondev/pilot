import type { HookApprovalMode } from './types.js'
import { isRecord } from '../core/guards.js'
import { hookPermissionMode } from './types.js'

/**
 * The tool arguments exactly as the model supplied them. Nothing is added: a hook that echoes this
 * back as `updatedInput` would otherwise write Pilot's own field into the real call.
 */
export const toolInputOf = (args: unknown): Record<string, unknown> => (isRecord(args) ? args : {})

export const toolResponseOf = (
  name: string,
  output: string,
  isError: boolean,
  args: unknown,
  images: readonly { mimeType: string }[] = [],
): Record<string, unknown> => {
  const input = isRecord(args) ? args : {}
  const path = input.path

  if (name === 'bash') {
    return {
      stdout: output,
      stderr: '',
      interrupted: false,
      success: !isError,
    }
  }

  if (name === 'write' || name === 'edit') {
    return {
      ...(typeof path === 'string' ? { filePath: path } : {}),
      success: !isError,
    }
  }

  return {
    content: output,
    success: !isError,
    ...(images.length ? { images: images.map((image) => ({ mimeType: image.mimeType })) } : {}),
  }
}

export const permissionModeOf = (mode: HookApprovalMode | undefined, raw?: unknown) =>
  hookPermissionMode(mode, raw)
