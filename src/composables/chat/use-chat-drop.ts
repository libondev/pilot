import { computed, ref } from 'vue'
import { electronApi } from '../../ipc/electron-api.js'
import { isAttachableImage } from './attachments.js'

type ChatDropContext = {
  /** An archived conversation takes no new turn, so a drop over it is ignored. */
  disabled: () => boolean
  addImages: (files: readonly File[]) => void
  addPaths: (paths: readonly string[]) => void
}

const isFileDrag = (event: DragEvent) => event.dataTransfer?.types.includes('Files') === true

/**
 * Dropping onto the chat: a picture goes in as the picture itself, anything else as a mention — the
 * same split a paste makes.
 */
export const useChatDrop = ({ disabled, addImages, addPaths }: ChatDropContext) => {
  // Drops are counted rather than flagged: every child the pointer crosses sends its own enter/leave
  const dragDepth = ref(0)
  const dragActive = computed(() => dragDepth.value > 0)

  const onDragEnter = (event: DragEvent) => {
    if (disabled() || !isFileDrag(event)) {
      return
    }

    event.preventDefault()
    dragDepth.value += 1
  }

  const onDragOver = (event: DragEvent) => {
    if (!isFileDrag(event)) {
      return
    }

    // Only a target that cancelled the drag receives the drop
    event.preventDefault()

    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'copy'
    }
  }

  const onDragLeave = (event: DragEvent) => {
    if (isFileDrag(event)) {
      dragDepth.value = Math.max(0, dragDepth.value - 1)
    }
  }

  const onDrop = (event: DragEvent) => {
    dragDepth.value = 0

    if (!isFileDrag(event)) {
      return
    }

    event.preventDefault()

    if (disabled()) {
      return
    }

    const dropped = Array.from(event.dataTransfer?.items ?? []).flatMap((item) => {
      const file = item.kind === 'file' ? item.getAsFile() : null

      return file ? [file] : []
    })

    // The path has to be read while the drop is handled: a File in the sandboxed renderer carries none
    const paths = dropped.flatMap((file) => {
      if (isAttachableImage(file)) {
        return []
      }

      const path = electronApi?.getPathForFile(file) ?? ''

      return path ? [path] : []
    })

    addImages(dropped.filter(isAttachableImage))
    addPaths(paths)
  }

  return { dragActive, onDragEnter, onDragOver, onDragLeave, onDrop }
}
