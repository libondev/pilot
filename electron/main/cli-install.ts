import { app, ipcMain } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { AppError } from '../../shared/core/app-error.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { isMac, platformName } from '../../shared/platform.js'
import { dataDir } from '../../shared/storage/json-file.js'

const run = promisify(execFile)

type ExecFailure = Error & { code?: number | string | null; stderr?: string; stdout?: string }

// Both PATH helpers below fail the same way: the exit code is what the message needs, and the
// command is not echoed because it embeds the user's PATH.
const runCommand = async (file: string, args: string[], code: string) => {
  try {
    await run(file, args)
  } catch (error) {
    const failure = error as ExecFailure

    throw new AppError(code, { code: String(failure.code ?? 'unknown') }, { cause: error })
  }
}

const cliEntry = () =>
  app.isPackaged
    ? path.join(process.resourcesPath, 'cli', 'index.mjs')
    : path.join(process.env.APP_ROOT ?? process.cwd(), 'cli-dist', 'index.mjs')

const binDir = () => path.join(app.getPath('userData'), 'bin')
const shimFile = () => path.join(binDir(), 'pilot')

// PATH gets the shim, not the app binary: running Electron as plain Node is the only way the command
// inherits the terminal's stdout and returns its own exit code
const writeShims = () => {
  const exe = process.execPath
  const entry = cliEntry()
  // Baked in rather than derived by the CLI, so both sides can never end up on different paths
  const home = dataDir()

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
  isMac ? '/usr/local/bin/pilot' : path.join(os.homedir(), '.local', 'bin', 'pilot')

const exposeWindows = () =>
  runCommand(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', pathScript(binDir(), true)],
    'cli.path.powershell',
  )

const hideWindows = () =>
  runCommand(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', pathScript(binDir(), false)],
    'cli.path.powershell',
  )

const exposeMac = () =>
  runCommand(
    'osascript',
    [
      '-e',
      `do shell script "ln -sf '${shimFile()}' '${linkFile()}'" with administrator privileges`,
    ],
    'cli.path.osascript',
  )

const hideMac = () =>
  runCommand(
    'osascript',
    ['-e', `do shell script "rm -f '${linkFile()}'" with administrator privileges`],
    'cli.path.osascript',
  )

const exposeLinux = async () => {
  mkdirSync(path.dirname(linkFile()), { recursive: true })
  rmSync(linkFile(), { force: true })
  symlinkSync(shimFile(), linkFile())
}

const hideLinux = async () => {
  rmSync(linkFile(), { force: true })
}

// Each platform keeps its own way of putting a directory on PATH; only the dispatch is shared.
const pathAdapters = {
  win32: { expose: exposeWindows, hide: hideWindows },
  darwin: { expose: exposeMac, hide: hideMac },
  linux: { expose: exposeLinux, hide: hideLinux },
} as const

const pathAdapter = () => pathAdapters[platformName]

const exposePath = () => pathAdapter().expose()
const hidePath = () => pathAdapter().hide()

const install = async () => {
  const entry = cliEntry()

  if (!existsSync(entry)) {
    throw new AppError(app.isPackaged ? 'cli.entry.missing' : 'cli.entry.missingDev', { entry })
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
  ipcMain.handle(ipcChannels.cli.status, () => existsSync(shimFile()))
  ipcMain.handle(ipcChannels.cli.install, install)
  ipcMain.handle(ipcChannels.cli.uninstall, uninstall)
}
