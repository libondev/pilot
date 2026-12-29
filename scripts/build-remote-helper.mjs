import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

// The helper runs inside the remote Linux host (WSL distro, SSH server or Codespace), so every
// build is a static linux binary regardless of the host OS this script runs on.

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const sourceDir = join(root, 'helper')
const outputDir = join(root, 'resources', 'remote-helper')
const manifestFile = join(outputDir, 'manifest.json')
const protocolGo = join(sourceDir, 'protocol.go')
const protocolTs = join(root, 'electron', 'main', 'workspace', 'protocol.ts')
const manifestSchema = 1

const hostOs = process.platform === 'win32' ? 'windows' : process.platform
const hostArch = process.arch === 'x64' ? 'amd64' : process.arch === 'ia32' ? '386' : process.arch

const helperTargets = [
  { source: sourceDir, goos: 'linux', goarch: 'amd64', file: 'pilot-helper-linux-amd64' },
  { source: sourceDir, goos: 'linux', goarch: 'arm64', file: 'pilot-helper-linux-arm64' },
  {
    source: join(sourceDir, 'askpass'),
    goos: hostOs,
    goarch: hostArch,
    file: `pilot-askpass-${hostOs}-${hostArch}${hostOs === 'windows' ? '.exe' : ''}`,
  },
]

const flag = (name) => process.argv.includes(name)
const checkOnly = flag('--check')
const force = flag('--force') || process.env.PILOT_FORCE_HELPER_BUILD === '1'

const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, ...options })

  if (result.error) {
    return { ok: false, missing: result.error.code === 'ENOENT', output: result.error.message }
  }

  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`

  return { ok: result.status === 0, missing: false, output: output.trim() }
}

const runAsync = (command, args, options = {}) =>
  new Promise((resolvePromise) => {
    const child = spawn(command, args, { windowsHide: true, ...options })
    let stdout = ''
    let stderr = ''

    child.stdout?.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr?.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('error', (error) => {
      resolvePromise({ ok: false, missing: error.code === 'ENOENT', output: error.message })
    })
    child.on('close', (status) => {
      resolvePromise({ ok: status === 0, missing: false, output: `${stdout}${stderr}`.trim() })
    })
  })

const hasHostGo = () => run('go', ['version']).ok

const shQuote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`

const windowsPathToWsl = (windowsPath) => {
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(windowsPath)

  if (!match) {
    throw new Error(`Cannot map ${windowsPath} to a WSL path.`)
  }

  return `/mnt/${match[1].toLowerCase()}/${match[2].replaceAll('\\', '/')}`
}

const versionOf = (file, pattern, label) => {
  const match = pattern.exec(readFileSync(file, 'utf8'))

  if (!match?.[1]) {
    throw new Error(`Could not read ${label} from ${file}.`)
  }

  return match[1]
}

const protocolVersions = () => {
  const helperVersion = versionOf(protocolGo, /helperVersion\s*=\s*"([^"]+)"/, 'helperVersion')
  const clientVersion = versionOf(
    protocolTs,
    /remoteHelperVersion\s*=\s*['"]([^'"]+)['"]/,
    'remoteHelperVersion',
  )

  if (helperVersion !== clientVersion) {
    throw new Error(
      `helper version mismatch: helper/protocol.go has helperVersion ${helperVersion}, ` +
        `electron/main/workspace/protocol.ts has remoteHelperVersion ${clientVersion}. ` +
        'Bump both together before building or packaging.',
    )
  }

  return { helperVersion, clientVersion }
}

const sourceHashOf = () => {
  const files = []

  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)

      if (entry.isDirectory()) {
        visit(full)
      } else if (entry.isFile()) {
        files.push(full)
      }
    }
  }

  visit(sourceDir)
  files.sort((left, right) =>
    relative(sourceDir, left)
      .split(sep)
      .join('/')
      .localeCompare(relative(sourceDir, right).split(sep).join('/')),
  )

  const hash = createHash('sha256')

  for (const file of files) {
    hash.update(relative(sourceDir, file).split(sep).join('/'))
    hash.update('\0')
    hash.update(readFileSync(file))
    hash.update('\0')
  }

  return hash.digest('hex')
}

const fileDigest = (file) => {
  const content = readFileSync(file)
  const sha256 = createHash('sha256').update(content).digest('hex')

  return { sha256, size: content.length }
}

const readManifest = () => {
  if (!existsSync(manifestFile)) {
    return null
  }

  try {
    const parsed = JSON.parse(readFileSync(manifestFile, 'utf8'))

    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

const validationError = (versions, sourceHash) => {
  const manifest = readManifest()

  if (!manifest) {
    return 'Missing manifest.json (run "pnpm build:helper" to generate the remote helper artifacts).'
  }

  if (manifest.schema !== manifestSchema) {
    return `Unsupported manifest schema ${String(manifest.schema)}; run "pnpm build:helper" to rebuild.`
  }

  if (manifest.helperVersion !== versions.helperVersion) {
    return `Helper artifacts are for version ${String(manifest.helperVersion)}, but sources are ${versions.helperVersion}; run "pnpm build:helper".`
  }

  if (manifest.sourceHash !== sourceHash) {
    return 'Helper sources changed since the artifacts were built; run "pnpm build:helper" to rebuild them.'
  }

  const files = manifest.files && typeof manifest.files === 'object' ? manifest.files : {}

  for (const target of helperTargets) {
    const file = join(outputDir, target.file)
    const expected = files[target.file]

    if (!existsSync(file)) {
      return `Missing helper binary ${target.file}.`
    }

    if (!expected || typeof expected.sha256 !== 'string') {
      return `Manifest does not record ${target.file}; run "pnpm build:helper".`
    }

    const actual = fileDigest(file)

    if (actual.sha256 !== expected.sha256 || actual.size !== expected.size) {
      return `${target.file} does not match manifest.json; run "pnpm build:helper" to rebuild.`
    }
  }

  return null
}

const buildError = (reason) =>
  `Remote helper artifacts are not ready (${reason}).\n` +
  `Run "pnpm build:helper" on a machine with Go 1.22+ ` +
  `(on Windows without host Go it uses Go inside a WSL distribution; set PILOT_WSL_DISTRO to pick one), ` +
  `or copy a matching resources/remote-helper/ folder built from the same helper sources.\n` +
  `The resources/remote-helper/ folder is gitignored and is not part of the repository.`

const hostGoBuild = async (target) => {
  const result = await runAsync(
    'go',
    ['build', '-trimpath', '-ldflags', '-s -w', '-o', join(outputDir, target.file), '.'],
    {
      cwd: target.source,
      env: { ...process.env, CGO_ENABLED: '0', GOOS: target.goos, GOARCH: target.goarch },
    },
  )

  if (!result.ok) {
    throw new Error(`go build failed for ${target.file}:\n${result.output}`)
  }
}

const detectWslDistro = () => {
  const configured = process.env.PILOT_WSL_DISTRO?.trim()

  if (configured) {
    return configured
  }

  const listed = spawnSync('wsl.exe', ['-l', '-q'], { windowsHide: true })

  if (listed.status !== 0 || !listed.stdout) {
    throw new Error('No Go toolchain on PATH and no WSL distro could be listed.')
  }

  const names = listed.stdout
    .toString('utf16le')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.replaceAll('\u0000', '').trim())
    .filter(Boolean)

  if (!names.length) {
    throw new Error('No Go toolchain on PATH and no WSL distro is installed.')
  }

  return names[0]
}

const wslGoBuild = async (distro, target) => {
  const source = windowsPathToWsl(target.source)
  const output = windowsPathToWsl(join(outputDir, target.file))
  const script =
    `cd ${shQuote(source)} && ` +
    `CGO_ENABLED=0 GOOS=${target.goos} GOARCH=${target.goarch} ` +
    `go build -trimpath -ldflags ${shQuote('-s -w')} -o ${shQuote(output)} .`

  const result = await runAsync('wsl.exe', ['-d', distro, '-e', 'bash', '-lc', script])

  if (!result.ok) {
    throw new Error(`WSL go build failed for ${target.file}:\n${result.output}`)
  }
}

const writeManifest = (versions, sourceHash) => {
  const files = {}

  for (const target of helperTargets) {
    files[target.file] = fileDigest(join(outputDir, target.file))
  }

  const manifest = {
    schema: manifestSchema,
    helperVersion: versions.helperVersion,
    clientVersion: versions.clientVersion,
    sourceHash,
    files,
  }

  writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
}

const main = async () => {
  const versions = protocolVersions()
  const sourceHash = sourceHashOf()

  if (checkOnly) {
    const reason = validationError(versions, sourceHash)

    if (reason) {
      console.error(buildError(reason))
      process.exit(1)
    }

    console.log(`remote helper artifacts are ready (helper ${versions.helperVersion})`)
    return
  }

  mkdirSync(outputDir, { recursive: true })

  if (!force) {
    const reason = validationError(versions, sourceHash)

    if (!reason) {
      console.log(`remote helper artifacts are up to date (helper ${versions.helperVersion})`)
      return
    }
  }

  const useHostGo = hasHostGo()

  if (!useHostGo && process.platform !== 'win32') {
    throw new Error(
      'Go is required to build the remote helper. Install Go 1.22+ and run "pnpm build:helper" again.',
    )
  }

  const distro = useHostGo ? null : detectWslDistro()

  await Promise.all(
    helperTargets.map(async (target) => {
      if (useHostGo) {
        await hostGoBuild(target)
      } else {
        await wslGoBuild(distro, target)
      }

      const bytes = statSync(join(outputDir, target.file)).size
      console.log(`built ${target.file} (${Math.round(bytes / 1024)} KiB)`)
    }),
  )

  writeManifest(versions, sourceHash)

  if (!useHostGo) {
    console.log(`built with Go from WSL distro ${distro}`)
  }
}

try {
  await main()
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
