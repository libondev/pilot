import { createRequire } from 'node:module'
import { delimiter, dirname } from 'node:path'
import { logError } from './log.js'

/**
 * pi's `grep` and `find` drive external binaries (`rg`, `fd`) that it does not ship: it looks in its
 * own cache, then on PATH, then downloads from GitHub — which fails on machines that cannot reach
 * GitHub, and a search then fails outright.
 *
 * Pilot ships ripgrep as an npm dependency instead. The binary travels in a platform package from
 * the npm registry, so installing Pilot's dependencies is all it takes; putting its folder on PATH
 * here is what makes pi's PATH probe find it.
 */
export const prepareToolPath = () => {
  try {
    // The base only decides where resolution starts; the platform package sits next to the app's
    // own dependencies, so the app's context finds it either way
    const require = createRequire(import.meta.url)
    const platformPackage = `@vscode/ripgrep-${process.platform}-${process.arch}`
    const binary = process.platform === 'win32' ? 'rg.exe' : 'rg'
    const resolved = dirname(require.resolve(`${platformPackage}/bin/${binary}`))

    // In a packaged app the resolution lands inside app.asar, which the OS cannot execute from;
    // electron-builder unpacks the binary next to it, and PATH has to name that place
    const folder = resolved.includes('app.asar')
      ? resolved.replace('app.asar', 'app.asar.unpacked')
      : resolved

    if (!process.env.PATH?.includes(folder)) {
      process.env.PATH = `${folder}${delimiter}${process.env.PATH ?? ''}`
    }
  } catch (error) {
    // Not installed, or another platform: pi's own search and download still apply
    logError('tools', 'could not put the bundled ripgrep on PATH', error)
  }
}
