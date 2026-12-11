import type { ImagePreviewItem } from 'pxd'
import { inject, nextTick, provide, shallowRef, type InjectionKey, type Ref } from 'vue'

/**
 * One viewer for the conversation on screen: a `PImagePreview` mounts a teleport, overlay and focus
 * trap even unopened, so one per picture cost too much.
 */

type ImageViewerHandle = { open: (index?: number) => void }
type OpenImageViewer = (next: readonly ImagePreviewItem[], index?: number) => Promise<void>

// Symbol.for survives a hot update, so provide and inject still resolve to the same symbol.
const IMAGE_VIEWER = Symbol.for('fe.chat.imageViewer') as InjectionKey<OpenImageViewer>

export const provideImageViewer = (viewer: Ref<ImageViewerHandle | undefined>) => {
  const items = shallowRef<ImagePreviewItem[]>([])
  let latest = 0

  /**
   * `data` is a prop, so the host has only seen `next` after the next tick; an overtaken request is
   * dropped rather than applied to the items that replaced it.
   */
  const open: OpenImageViewer = async (next, index = 0) => {
    const request = (latest += 1)

    items.value = [...next]

    await nextTick()

    if (request === latest) {
      viewer.value?.open(index)
    }
  }

  provide(IMAGE_VIEWER, open)

  return { items, open }
}

const noopOpen: OpenImageViewer = async () => {}

export const useImageViewer = (): OpenImageViewer => inject(IMAGE_VIEWER, noopOpen)
