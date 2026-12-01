import type { BashSpawnContext, BashToolOptions } from '@earendil-works/pi-coding-agent'
import { getShellConfig } from '@earendil-works/pi-coding-agent'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isWindows } from '../../../shared/platform.js'
import { withSystemProxy } from './proxy-env.js'

/**
 * What Windows adds to a bash call, and why it cannot be left to the shell.
 *
 * A `-c` script reaches bash as one command-line argument, and MSYS — the runtime under Git Bash —
 * unescapes `\\` to `\` while reading it. A script whose text needs a literal backslash therefore
 * arrives one level short: `'C:\\Program Files'` reaches node as `'C:\Program Files'`, whose `\P` is
 * a plain `P`, and the call fails with ENOENT. Writing the script to a file keeps its bytes off the
 * command line; the stub that runs it holds no backslash of its own.
 *
 * A native Windows program (where.exe, tasklist, ...) writes in the console's code page — GBK on a
 * Chinese system — while the tool decodes the bytes as UTF-8. Switching the console to UTF-8 first
 * makes those programs write something the model can read.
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

/** Every script folder this process creates starts with it; that is how the sweep finds them. */
const scriptPrefix = 'pilot-bash-'

/**
 * A Windows path with forward separators reaches Git Bash as itself, and the command line is left
 * with no backslash for MSYS to collapse.
 */
const slashOf = (path: string) => path.replaceAll('\\', '/')

/**
 * The script's path travels in the environment, not on the command line: a temp folder can hold a
 * space, an apostrophe or a character outside ASCII, which neither quoting nor the argv rewrite can be
 * trusted with.
 */
const scriptVariable = 'PILOT_BASH_SCRIPT'

const scriptedRequest = (command: string, withScriptFile: boolean) => {
  if (!withScriptFile) {
    return undefined
  }

  const folder = mkdtempSync(join(tmpdir(), scriptPrefix))
  const file = join(folder, 'command.sh')

  // Owner-only, like every other file Pilot writes: a command can carry a secret in its arguments
  writeFileSync(file, command, { encoding: 'utf8', mode: 0o600 })

  return {
    script: slashOf(file),
    // The script's own `exit` leaves only the child bash, so the folder is removed either way. A
    // call that is killed never reaches the cleanup; the sweep at startup takes what it left.
    command: `f="$${scriptVariable}"; unset ${scriptVariable}; "\${BASH:-bash}" "$f"; s=$?; rm -rf "\${f%/*}"; exit $s`,
  }
}

export const bashToolOptions = (env: () => Record<string, string>): BashToolOptions => {
  const config = windowsShellConfig()
  // WSL reads commands from stdin and cannot see a Windows temp path
  const withScriptFile = config !== null && config.commandTransport !== 'stdin'

  return {
    // Otherwise pi probes the disk and PATH again for every command
    ...(config ? { shellPath: config.shell } : {}),
    ...(withScriptFile ? { commandPrefix: 'chcp.com 65001 >/dev/null 2>&1' } : {}),
    spawnHook: (ctx: BashSpawnContext) => {
      const scripted = scriptedRequest(ctx.command, withScriptFile)

      return {
        ...ctx,
        command: scripted?.command ?? ctx.command,
        env: withSystemProxy({
          ...ctx.env,
          ...env(),
          ...(scripted ? { [scriptVariable]: scripted.script } : {}),
        }),
      }
    },
  }
}

/**
 * Removes the script folders a killed call left behind. Runs once, before a run can create one: the
 * app holds the single-instance lock, so every folder matching the prefix belongs to a dead process.
 */
export const sweepBashScripts = () => {
  if (!isWindows) {
    return
  }

  const base = tmpdir()
  let entries: string[]

  try {
    entries = readdirSync(base)
  } catch {
    return
  }

  for (const entry of entries) {
    if (!entry.startsWith(scriptPrefix)) {
      continue
    }

    try {
      rmSync(join(base, entry), { recursive: true, force: true })
    } catch {
      // In use or already gone; the next start tries again
    }
  }
}
