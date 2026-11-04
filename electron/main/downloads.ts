import { app } from 'electron'
import { homedir } from 'node:os'

/** The folder a generated page or report lands in out of the box. */
export const downloadsDir = () => {
  try {
    return app.getPath('downloads')
  } catch {
    return homedir()
  }
}
