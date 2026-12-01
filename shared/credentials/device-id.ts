import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { isMac, isWindows } from '../platform.js'

/**
 * The OS installation's identity, read at runtime and never written; it only has to be unique, so a
 * copied secrets file cannot be opened elsewhere.
 */
let cached: string | undefined

const readTrimmed = (file: string) => {
  try {
    return readFileSync(file, 'utf8').trim()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return ''
    }

    throw error
  }
}

const run = (file: string, args: string[]) =>
  execFileSync(file, args, { encoding: 'utf8', windowsHide: true })

const linuxId = () => readTrimmed('/etc/machine-id') || readTrimmed('/var/lib/dbus/machine-id')

const windowsId = () => {
  const reg = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe')
  const output = run(reg, ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'])

  return /MachineGuid\s+REG_SZ\s+(\S+)/i.exec(output)?.[1] ?? ''
}

const darwinId = () => {
  const output = run('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'])

  return /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(output)?.[1] ?? ''
}

export const machineId = () => {
  if (cached) {
    return cached
  }

  let value = ''

  if (isWindows) {
    value = windowsId()
  } else if (isMac) {
    value = darwinId()
  } else {
    value = linuxId()
  }

  if (!value) {
    throw new Error(
      `Pilot could not read the machine id on ${process.platform}, so a secret cannot be bound to this computer.`,
    )
  }

  cached = value

  return value
}
