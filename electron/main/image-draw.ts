import type {
  DrawImageOptions,
  GeneratedImages,
  ReferenceImage,
} from '../../shared/tools/generate-image.js'
import type { ResolvedPath } from './tools/paths.js'
import type { Models } from '@earendil-works/pi-ai'
import { readFile, stat } from 'node:fs/promises'
import {
  maxChatImageBytes,
  maxChatImages,
  maxChatImagesTotalBytes,
} from '../../shared/chat/chat.js'
import { detectImageMimeType } from '../../shared/core/image-bytes.js'
import { readModelProviders } from '../../shared/providers/model-providers.js'
import { createModelRuntime } from '../../shared/providers/model-runtime.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { credentialStore } from './credentials.js'
import { generateImage } from './generate-image.js'
import { currentSettings } from './settings-store.js'

const mbOf = (bytes: number) => Math.round(bytes / 1024 / 1024)

/**
 * Loads local reference images for `generate_image`, enforcing the same count, byte-size and
 * magic-byte image-format caps as chat attachments.
 */
export const readReferenceImages = async (
  paths: readonly string[] | undefined,
  resolvePath: (path: string) => ResolvedPath,
): Promise<ReferenceImage[]> => {
  if (!paths || paths.length === 0) {
    return []
  }

  if (paths.length > maxChatImages) {
    throw new Error(`At most ${maxChatImages} reference images can be attached.`)
  }

  const images: ReferenceImage[] = []
  let totalBytes = 0

  for (const raw of paths) {
    const resolved = resolvePath(raw).path
    let stats

    try {
      stats = await stat(resolved)
    } catch {
      throw new Error(`Reference image "${raw}" could not be read.`)
    }

    if (!stats.isFile()) {
      throw new Error(`Reference image "${raw}" is not a file.`)
    }

    if (stats.size > maxChatImageBytes) {
      throw new Error(
        `Reference image "${raw}" exceeds the ${mbOf(maxChatImageBytes)} MB per-image limit.`,
      )
    }

    totalBytes += stats.size

    if (totalBytes > maxChatImagesTotalBytes) {
      throw new Error(
        `Reference images exceed the ${mbOf(maxChatImagesTotalBytes)} MB total size limit.`,
      )
    }

    const bytes = await readFile(resolved)

    if (bytes.byteLength > maxChatImageBytes) {
      throw new Error(
        `Reference image "${raw}" exceeds the ${mbOf(maxChatImageBytes)} MB per-image limit.`,
      )
    }

    const mimeType = detectImageMimeType(bytes)

    if (!mimeType) {
      throw new Error(`Reference image "${raw}" is not a supported PNG, JPEG, WebP or GIF image.`)
    }

    images.push({ data: bytes.toString('base64'), mimeType })
  }

  return images
}

/**
 * One drawing, with the model and its key read when the call runs rather than when the host was built:
 * a settings change applies to the next picture. A caller that already holds a runtime passes it in.
 */
export const drawPicture = async (
  prompt: string,
  options: DrawImageOptions & { models?: Models } = {},
): Promise<GeneratedImages> => {
  const stored = currentSettings()[settingsKeys.tools.imageModel]
  const models =
    options.models ??
    createModelRuntime(readModelProviders(), async (provider) =>
      provider.credentialId ? await credentialStore.get(provider.credentialId) : undefined,
    )

  return generateImage(models, prompt, {
    ...(options.images?.length ? { images: options.images } : {}),
    ...(options.aspectRatio ? { aspectRatio: options.aspectRatio } : {}),
    ...(options.size ? { size: options.size } : {}),
    ...(typeof stored === 'string' && stored ? { stored } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  })
}
