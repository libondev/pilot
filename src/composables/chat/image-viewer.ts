import type { ImagePreviewItem } from 'pxd'
import { nextTick, shallowRef } from 'vue'

/**
 * One viewer per window: a `PImagePreview` mounts a teleport, an overlay and a focus trap even when
 * it is never opened, so one per picture cost a chat's worth of them.
 */

type ImageViewerHandle = { open: (index?: number) => void }

const items = shallowRef<ImagePreviewItem[]>([])
const handles: ImageViewerHandle[] = []
let latest = 0

export const imageViewerItems = items

/** The newest registration opens, which is what a window with two panes wants. Answers the unbind. */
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
 * `data` is a prop, so the host has only seen `next` after the next tick. An overtaken request is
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
