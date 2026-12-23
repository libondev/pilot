import type { BashToolOptions } from '@earendil-works/pi-coding-agent'
import {
  getShellConfig,
  SHELL_COMMAND_ENV_VAR,
  type ShellConfig,
} from '@earendil-works/pi-coding-agent'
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
let cachedShell: ShellConfig | null | undefined

const shellConfig = (): ShellConfig | null => {
  if (cachedShell === undefined) {
    try {
      cachedShell = getShellConfig()
    } catch {
      cachedShell = null
    }
  }

  return cachedShell
}

/** Null when no bash is found, so pi's own exec reports the paths it searched. */
export const windowsShellConfig = (): ShellConfig | null => (isWindows ? shellConfig() : null)

const codePagePrefix = 'chcp.com 65001 >/dev/null 2>&1'

export const bashToolOptions = (env: () => Record<string, string>): BashToolOptions => {
  const config = windowsShellConfig()
  // WSL reads commands from stdin, which would take the prefix as the command itself
  const withCodePage = config !== null && config.commandTransport !== 'stdin'

  return {
    ...(withCodePage ? { commandPrefix: codePagePrefix } : {}),
    spawnHook: (ctx) => ({
      ...ctx,
      env: withSystemProxy({ ...ctx.env, ...env() }),
    }),
  }
}

/** The shell path when Windows bash runs commands through Cygwin (Git Bash, MSYS2, Cygwin). */
export const windowsBashShellPath = (): string | null => {
  const config = shellConfig()

  return config && (config.commandTransport ?? 'argv') === 'env' ? config.shell : null
}

export type BashSpawn = {
  shell: string
  args: string[]
  env: NodeJS.ProcessEnv
  /** Set when the command travels on stdin (WSL's bash), which the caller must write and close. */
  stdinCommand?: string
}

/** The shell, argv and environment one bash command runs with, shared by pi's sync tool and a background process. */
export const bashSpawnOf = (command: string, env: Record<string, string>): BashSpawn => {
  const config = shellConfig()

  if (!config) {
    throw new Error('No shell is available to run bash commands.')
  }

  const transport = config.commandTransport ?? 'argv'
  const withCodePage = windowsShellConfig() !== null && transport !== 'stdin'
  const full = withCodePage ? `${codePagePrefix}\n${command}` : command
  const shellEnv = withSystemProxy({ ...process.env, ...env })

  return {
    shell: config.shell,
    args: transport === 'argv' ? [...config.args, full] : [...config.args],
    env: transport === 'env' ? { ...shellEnv, [SHELL_COMMAND_ENV_VAR]: full } : shellEnv,
    ...(transport === 'stdin' ? { stdinCommand: full } : {}),
  }
}
