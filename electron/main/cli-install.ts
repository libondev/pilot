import { app, ipcMain } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { settingsDir } from '../../shared/settings-file.js'

const run = promisify(execFile)

type ExecFailure = Error & { code?: number | string | null; stderr?: string; stdout?: string }

const cliEntry = () =>
  app.isPackaged
    ? path.join(process.resourcesPath, 'cli', 'index.mjs')
    : path.join(process.env.APP_ROOT, 'cli-dist', 'index.mjs')

const binDir = () => path.join(app.getPath('userData'), 'bin')
const shimFile = () => path.join(binDir(), 'pilot')

// PATH gets the shim, not the app binary: running Electron as plain Node is the only way the command
// inherits the terminal's stdout and returns its own exit code
const writeShims = () => {
  const exe = process.execPath
  const entry = cliEntry()
  // Baked in rather than derived by the CLI, so both sides can never end up on different paths
  const home = settingsDir()

  mkdirSync(binDir(), { recursive: true })
  // cmd.exe only resolves .cmd, Git Bash only resolves the extension-less one
  writeFileSync(
    shimFile(),
    `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 PILOT_HOME="${home}" "${exe}" "${entry}" "$@"\n`,
    { mode: 0o755 },
  )
  writeFileSync(
    `${shimFile()}.cmd`,
    `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\nset PILOT_HOME=${home}\r\n"${exe}" "${entry}" %*\r\n`,
  )
}

// The full command is part of every failure message, so a copied error is enough to see what ran
const runPowerShell = async (args: string[]) => {
  try {
    await run('powershell.exe', args)
  } catch (error) {
    const failure = error as ExecFailure

    throw new Error(
      [
        'PowerShell failed while updating the user PATH.',
        `command: powershell.exe ${args.join(' ')}`,
        `exit code: ${failure.code ?? 'unknown'}`,
        `stderr: ${failure.stderr?.trim() || '(empty)'}`,
      ].join('\n'),
    )
  }
}

// No PowerShell cmdlet broadcasts an environment change, so P/Invoke WM_SETTINGCHANGE; without it
// explorer keeps its cached environment block and later terminals still resolve the old PATH
const broadcast = `Add-Type -Namespace W -Name B -MemberDefinition '[DllImport("user32.dll",CharSet=CharSet.Auto,SetLastError=true)]public static extern IntPtr SendMessageTimeout(IntPtr hWnd,uint Msg,UIntPtr wParam,string lParam,uint fuFlags,uint uTimeout,out UIntPtr lpdwResult);';[W.B]::SendMessageTimeout([IntPtr]0xffff,0x1a,[UIntPtr]::Zero,'Environment',2,5000,[ref][UIntPtr]::Zero)|Out-Null`

// [Environment]::SetEnvironmentVariable would downgrade PATH to REG_SZ and turn %VAR% entries into
// dead text, so write the registry directly and keep the value type
const pathScript = (dir: string, add: boolean) => {
  const d = dir.replace(/'/g, "''")
  const next = add
    ? `if($p -like '*${d}*'){$p}else{"${d};$p"}`
    : `(@($p -split ';') | Where-Object {$_ -ne '${d}'}) -join ';'`

  return [
    `$k='HKCU:\\Environment'`,
    `$p=(Get-Item $k).GetValue('Path','',[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)`,
    `$n=${next}`,
    `Set-ItemProperty -Path $k -Name Path -Value $n -Type ExpandString`,
    broadcast,
  ].join(';')
}

// No registry to write outside Windows, so expose a symlink in a directory that is normally already
// on PATH
const linkFile = () =>
  process.platform === 'darwin'
    ? '/usr/local/bin/pilot'
    : path.join(os.homedir(), '.local', 'bin', 'pilot')

const runOsascript = async (script: string) => {
  try {
    await run('osascript', ['-e', script])
  } catch (error) {
    const failure = error as ExecFailure

    throw new Error(
      [
        'osascript failed while updating PATH.',
        `script: ${script}`,
        `exit code: ${failure.code ?? 'unknown'}`,
        `stderr: ${failure.stderr?.trim() || '(empty)'}`,
        'A stderr containing -600 or -128 means the administrator prompt was not approved.',
      ].join('\n'),
    )
  }
}

const exposePath = async () => {
  if (process.platform === 'win32') {
    await runPowerShell(['-NoProfile', '-NonInteractive', '-Command', pathScript(binDir(), true)])
    return
  }

  if (process.platform === 'darwin') {
    await runOsascript(
      `do shell script "ln -sf '${shimFile()}' '${linkFile()}'" with administrator privileges`,
    )
    return
  }

  mkdirSync(path.dirname(linkFile()), { recursive: true })
  rmSync(linkFile(), { force: true })
  symlinkSync(shimFile(), linkFile())
}

const hidePath = async () => {
  if (process.platform === 'win32') {
    await runPowerShell(['-NoProfile', '-NonInteractive', '-Command', pathScript(binDir(), false)])
    return
  }

  if (process.platform === 'darwin') {
    await runOsascript(`do shell script "rm -f '${linkFile()}'" with administrator privileges`)
    return
  }

  rmSync(linkFile(), { force: true })
}

const install = async () => {
  const entry = cliEntry()

  if (!existsSync(entry)) {
    throw new Error(
      [
        `Command line tool entry not found: ${entry}`,
        `app.isPackaged=${app.isPackaged}`,
        `process.execPath=${process.execPath}`,
        app.isPackaged
          ? 'This installation looks incomplete: resources/cli/index.mjs is missing. Reinstall the app.'
          : 'This is a development build: run `vp pack` to generate cli-dist, then try again.',
      ].join('\n'),
    )
  }

  // PATH first, shim last: the status check only looks for the shim, so a failure in between cannot
  // leave the toggle claiming the tool is installed
  await exposePath()
  writeShims()
}

const uninstall = async () => {
  await hidePath()
  rmSync(binDir(), { recursive: true, force: true })
}

export const registerCliInstall = () => {
  ipcMain.handle('cli:status', () => existsSync(shimFile()))
  ipcMain.handle('cli:install', install)
  ipcMain.handle('cli:uninstall', uninstall)
}
