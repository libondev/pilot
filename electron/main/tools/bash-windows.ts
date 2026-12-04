import type { BashToolOptions } from '@earendil-works/pi-coding-agent'
import { getShellConfig } from '@earendil-works/pi-coding-agent'
import { isWindows } from '../../../shared/platform.js'
import { withSystemProxy } from './proxy-env.js'

/**
 * What Windows adds to a bash call, and why it cannot be left to the shell.
 *
 * A native Windows program (where.exe, tasklist, ...) writes in the console's code page — GBK on a
 * Chinese system — while the tool decodes the bytes as UTF-8. Switching the console to UTF-8 first
 * makes those programs write something the model can read.
 *
 * The command itself needs no rewriting: pi hands it to Git Bash in `PI_BASH_COMMAND`, because the
 * Cygwin runtime behind `bash.exe` cuts long command-line arguments and collapses their
 * backslashes.
 */

/** Resolved once: the probes hit the disk and PATH. */
let cachedShell: ReturnType<typeof getShellConfig> | null | undefined

/** Null when no bash is found, so pi's own exec reports the paths it searched. */
export const windowsShellConfig = () => {
  if (!isWindows) {
    return null
  }

  if (cachedShell === undefined) {
    try {
      cachedShell = getShellConfig()
    } catch {
      cachedShell = null
    }
  }

  return cachedShell
}

export const bashToolOptions = (env: () => Record<string, string>): BashToolOptions => {
  const config = windowsShellConfig()
  // WSL reads commands from stdin, which would take the prefix as the command itself
  const withCodePage = config !== null && config.commandTransport !== 'stdin'

  return {
    // Otherwise pi probes the disk and PATH again for every command
    ...(config ? { shellPath: config.shell } : {}),
    ...(withCodePage ? { commandPrefix: 'chcp.com 65001 >/dev/null 2>&1' } : {}),
    spawnHook: (ctx) => ({
      ...ctx,
      env: withSystemProxy({ ...ctx.env, ...env() }),
    }),
  }
}
