import type { BashSpawnContext, BashToolOptions } from '@earendil-works/pi-coding-agent'
import { getShellConfig } from '@earendil-works/pi-coding-agent'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * What Windows adds to a bash call, and why it cannot be left to the shell.
 *
 * A `-c` script reaches bash as one command-line argument, and MSYS — the runtime under Git Bash —
 * unescapes `\\` to `\` while reading that argument. A script whose text needs a literal backslash
 * therefore arrives one level short: the JavaScript literal `'C:\\Program Files'` reaches node as
 * `'C:\Program Files'`, whose `\P` is a plain `P`, and the call fails with ENOENT. Writing the
 * script to a file keeps its bytes off the command line; the stub that runs it holds no backslash
 * of its own.
 *
 * A native Windows program (where.exe, tasklist, ...) writes in the console's code page, which is
 * GBK on a Chinese system, while the tool decodes the bytes as UTF-8: every non-ASCII line comes
 * back as replacement characters. Switching the console to UTF-8 before the command makes those
 * programs write something the model can read.
 */

/** Every script folder this process creates starts with it; that is how the sweep finds them. */
const scriptPrefix = 'pilot-bash-'

/** Whether the resolved shell takes the script as a file instead of through `-c`. Computed once. */
let scriptFileShell: boolean | undefined

/**
 * WSL's legacy launcher already reads the script from stdin, and a Windows temp path does not exist
 * inside it; pi's own transport stays for that shell.
 */
const needsScriptFile = () => {
  if (process.platform !== 'win32') {
    return false
  }

  if (scriptFileShell === undefined) {
    try {
      scriptFileShell = getShellConfig().commandTransport !== 'stdin'
    } catch {
      // No shell at all: pi's own exec reports that, with the paths it searched
      return false
    }
  }

  return scriptFileShell
}

/**
 * A Windows path with forward separators reaches Git Bash as itself, and the command line is left
 * with no backslash for MSYS to collapse.
 */
const slashOf = (path: string) => path.replaceAll('\\', '/')

/**
 * The script's path travels in the environment, not on the command line: a temp folder can hold a
 * space, an apostrophe or a character outside ASCII, and neither quoting nor the argv rewrite can be
 * trusted with those. The stub only names the variable.
 */
const scriptVariable = 'PILOT_BASH_SCRIPT'

const scriptedRequest = (command: string) => {
  if (!needsScriptFile()) {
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

/** What the bash tool is built with on this platform: the script file, the code page, the hook env. */
export const bashToolOptions = (env: () => Record<string, string>): BashToolOptions => ({
  // The same shells the script file covers: WSL writes UTF-8 already and has no chcp.com
  ...(needsScriptFile() ? { commandPrefix: 'chcp.com 65001 >/dev/null 2>&1' } : {}),
  spawnHook: (ctx: BashSpawnContext) => {
    const scripted = scriptedRequest(ctx.command)

    return {
      ...ctx,
      command: scripted?.command ?? ctx.command,
      env: {
        ...ctx.env,
        ...env(),
        ...(scripted ? { [scriptVariable]: scripted.script } : {}),
      },
    }
  },
})

/**
 * Removes the script folders a killed call left behind. Runs once, before a run can create one: the
 * app holds the single-instance lock, so every folder matching the prefix belongs to a dead process.
 */
export const sweepBashScripts = () => {
  if (process.platform !== 'win32') {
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
