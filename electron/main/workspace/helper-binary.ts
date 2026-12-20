import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { RemoteError } from './protocol.js'

export type HelperArch = 'amd64' | 'arm64'

export const helperBinaryName = (arch: HelperArch) => `pilot-helper-linux-${arch}`

const hostGoArch = () =>
  process.arch === 'x64' ? 'amd64' : process.arch === 'ia32' ? '386' : process.arch

export const askpassBinaryName = () =>
  `pilot-askpass-${process.platform === 'win32' ? 'windows' : process.platform}-${hostGoArch()}${process.platform === 'win32' ? '.exe' : ''}`

const helperRoots = (): string[] => {
  const roots: string[] = []

  if (typeof process.resourcesPath === 'string' && process.resourcesPath) {
    roots.push(join(process.resourcesPath, 'remote-helper'))
  }

  if (process.env.APP_ROOT) {
    roots.push(join(process.env.APP_ROOT, 'resources', 'remote-helper'))
  }

  roots.push(join(process.cwd(), 'resources', 'remote-helper'))

  return [...new Set(roots)]
}

const findBinary = (name: string, label: string): string => {
  const candidates = helperRoots().map((root) => join(root, name))
  const found = candidates.find((candidate) => existsSync(candidate))

  if (!found) {
    throw new RemoteError(
      'helper_failed',
      `${label} is missing: ${candidates[0]}. Run "pnpm helper:build" first.`,
    )
  }

  return found
}

export const askpassBinaryPath = (): string =>
  process.env.PILOT_ASKPASS_BINARY?.trim() || findBinary(askpassBinaryName(), 'SSH askpass binary')

export const helperBinaryPath = (arch: HelperArch): string =>
  process.env.PILOT_HELPER_BINARY?.trim() ||
  findBinary(helperBinaryName(arch), 'Remote helper binary')
