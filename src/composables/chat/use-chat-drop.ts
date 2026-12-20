import { electronApi } from '../../ipc/electron-api.js'
import { useFileDrop } from '../use-file-drop.js'
import { isAttachableImage } from './attachments.js'

type ChatDropContext = {
  /** An archived conversation takes no new turn, so a drop over it is ignored. */
  disabled: () => boolean
  addImages: (files: readonly File[]) => void
  addPaths: (paths: readonly string[]) => void
}

/** A picture drops in as itself, anything else as a mention: the same split a paste makes. */
export const useChatDrop = ({ disabled, addImages, addPaths }: ChatDropContext) =>
  useFileDrop({
    disabled,
    onDrop: (event) => {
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
    },
  })
