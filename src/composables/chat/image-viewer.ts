import type { ImagePreviewItem } from 'pxd'
import { nextTick, shallowRef } from 'vue'

/**
 * One viewer for the conversation on screen: a `PImagePreview` mounts a teleport, overlay and focus
 * trap even unopened, so one per picture cost too much.
 */

type ImageViewerHandle = { open: (index?: number) => void }

const items = shallowRef<ImagePreviewItem[]>([])
const handles: ImageViewerHandle[] = []
let latest = 0

export const imageViewerItems = items

export const bindImageViewer = (handle: ImageViewerHandle) => {
  handles.push(handle)

  return () => {
    const at = handles.indexOf(handle)

    if (at >= 0) {
      handles.splice(at, 1)
    }
  }
}

/**
 * `data` is a prop, so the host has only seen `next` after the next tick; an overtaken request is
 * dropped rather than applied to the items that replaced it.
 */
export const openImageViewer = async (next: readonly ImagePreviewItem[], index = 0) => {
  const request = (latest += 1)

  items.value = [...next]

  await nextTick()

  if (request === latest) {
    handles.at(-1)?.open(index)
  }
}
