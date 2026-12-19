import { computed, shallowRef } from 'vue'

const isFileDrag = (event: DragEvent) => event.dataTransfer?.types.includes('Files') === true

/** Tracks a file drag over an element and hands the drop to `onDrop` once the file drag is confirmed. */
export const useFileDrop = (options: {
  disabled?: () => boolean
  onDrop: (event: DragEvent) => void
}) => {
  // Drops are counted rather than flagged: every child the pointer crosses sends its own enter/leave
  const dragDepth = shallowRef(0)
  const dragActive = computed(() => dragDepth.value > 0)

  const onDragEnter = (event: DragEvent) => {
    if (options.disabled?.() || !isFileDrag(event)) {
      return
    }

    event.preventDefault()
    dragDepth.value += 1
  }

  const onDragOver = (event: DragEvent) => {
    if (!isFileDrag(event)) {
      return
    }

    // A drop only fires over a target that cancelled the drag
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

    if (options.disabled?.()) {
      return
    }

    options.onDrop(event)
  }

  return { dragActive, onDragEnter, onDragOver, onDragLeave, onDrop }
}
