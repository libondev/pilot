import { execSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const workspaceFile = join(root, 'pnpm-workspace.yaml')
const modes = new Set(['patch', 'minor', 'major', 'latest'])
const args = process.argv.slice(2)
const mode = args.find((arg) => modes.has(arg)) ?? 'minor'
const dryRun = args.includes('--dry-run')
const noInstall = args.includes('--no-install')

const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The default catalog's lines, so a later top-level `vite:` rule cannot be mistaken for it. */
const catalogLines = (yaml) => {
  const eol = yaml.includes('\r\n') ? '\r\n' : '\n'
  const lines = yaml.split(/\r?\n/)
  const start = lines.findIndex((line) => /^catalog:\s*$/.test(line))

  if (start === -1) {
    throw new Error('pnpm-workspace.yaml has no catalog section')
  }

  let end = start + 1

  while (end < lines.length && (lines[end].trim() === '' || /^\s/.test(lines[end]))) {
    end += 1
  }

  return { lines, start, end, eol }
}

const catalogIndex = (yaml, name) => {
  const { lines, start, end } = catalogLines(yaml)
  const pattern = new RegExp(`^\\s*${escape(name)}:`)
  const found = []

  for (let index = start + 1; index < end; index += 1) {
    if (pattern.test(lines[index])) {
      found.push(index)
    }
  }

  if (found.length !== 1) {
    throw new Error(`pnpm-workspace.yaml has ${found.length} ${name} catalog entries, expected 1`)
  }

  return { lines, index: found[0], eol: yaml.includes('\r\n') ? '\r\n' : '\n' }
}

const catalogValue = (yaml, name) => {
  const { lines, index } = catalogIndex(yaml, name)
  const match = lines[index].match(/:\s*(.+)$/)

  if (!match) {
    throw new Error(`pnpm-workspace.yaml has no ${name} catalog value`)
  }

  return match[1].trim()
}

const setCatalogValue = (yaml, name, value) => {
  const { lines, index, eol } = catalogIndex(yaml, name)
  lines[index] = lines[index].replace(/:\s*.+$/, () => `: ${value}`)

  return lines.join(eol)
}

const compare = (left, right) => {
  const a = left.split('.').map(Number)
  const b = right.split('.').map(Number)

  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0)

    if (difference !== 0) {
      return difference
    }
  }

  return 0
}

const run = (command) => {
  execSync(command, { cwd: root, stdio: 'inherit' })
}

const main = async () => {
  run(
    `pnpx taze ${mode}${dryRun ? '' : ' -w'} --exclude vite-plus,@voidzero-dev/vite-plus-core`,
  )

  let yaml = readFileSync(workspaceFile, 'utf8')
  const currentPlus = catalogValue(yaml, 'vite-plus')
  const currentVite = catalogValue(yaml, 'vite')
  const current = currentPlus.replace(/^[~^]/, '')
  const [major, minor] = current.split('.').map(Number)
  const registry = (
    process.env.npm_config_registry ??
    process.env.NPM_CONFIG_REGISTRY ??
    'https://registry.npmjs.org'
  ).replace(/\/+$/, '')
  const response = await fetch(`${registry}/vite-plus`, {
    headers: { accept: 'application/vnd.npm.install-v1+json' },
  })

  if (!response.ok) {
    throw new Error(`Could not read vite-plus from ${registry}: ${response.status}`)
  }

  const packument = await response.json()
  const versions = Object.keys(packument.versions ?? {}).filter(
    (version) => !version.includes('-'),
  )
  const candidates = versions.filter((version) => {
    const [nextMajor, nextMinor] = version.split('.').map(Number)

    return (
      (mode === 'major' || mode === 'latest' || nextMajor === major) &&
      (mode !== 'patch' || nextMinor === minor)
    )
  })
  const target = candidates.sort(compare).at(-1)

  if (!target) {
    throw new Error(`No vite-plus ${mode} release matches ${currentPlus}`)
  }

  const coreSpec = packument.versions[target]?.dependencies?.vite
  const core = /^npm:@voidzero-dev\/vite-plus-core@(.+)$/.exec(coreSpec ?? '')?.[1]

  if (!core) {
    throw new Error(`vite-plus@${target} does not declare a @voidzero-dev/vite-plus-core dependency`)
  }

  console.log(`vite-plus  ${currentPlus} -> ${target}`)
  console.log(`vite       ${currentVite} -> ${coreSpec}`)

  if (dryRun) {
    return
  }

  yaml = setCatalogValue(yaml, 'vite-plus', target)
  yaml = setCatalogValue(yaml, 'vite', coreSpec)
  writeFileSync(workspaceFile, yaml)

  if (noInstall) {
    return
  }

  run('pnpm install')

  const installed = JSON.parse(
    readFileSync(join(root, 'node_modules/vite-plus/package.json'), 'utf8'),
  )

  if (installed.version !== target || installed.dependencies?.vite !== coreSpec) {
    throw new Error(
      `vite-plus@${installed.version} and ${installed.dependencies?.vite} do not match ` +
        `vite-plus@${target} and ${coreSpec}`,
    )
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
