import { execSync } from 'node:child_process'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const target = join(root, 'THIRD_PARTY_LICENSES.md')

const licenseTextOf = (dir) => {
  const names = readdirSync(dir)
    .filter((name) => /^(licen[cs]e|copying|notice)/i.test(name))
    .sort((left, right) => {
      const exactLeft = /^licen[cs]e$/i.test(left)
      const exactRight = /^licen[cs]e$/i.test(right)

      return Number(exactRight) - Number(exactLeft) || left.localeCompare(right)
    })

  return names.length
    ? readFileSync(join(dir, names[0]), 'utf8').replace(/\r\n/g, '\n').trim()
    : null
}

const authorText = (author) => {
  if (!author) {
    return ''
  }

  if (typeof author === 'string') {
    return author
  }

  return author.name ?? ''
}

const list = JSON.parse(
  execSync('pnpm licenses list --prod --json', {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  }),
)

const entries = []

for (const [license, packages] of Object.entries(list)) {
  for (const pkg of packages) {
    pkg.versions.forEach((version, index) => {
      const dir = pkg.paths[index]

      entries.push({
        name: pkg.name,
        version,
        license: pkg.license ?? license,
        author: authorText(pkg.author),
        text: licenseTextOf(dir),
      })
    })
  }
}

entries.sort(
  (left, right) => left.name.localeCompare(right.name) || left.version.localeCompare(right.version),
)

const byName = (entry) => `\`${entry.name}\` ${entry.version}`
const texts = new Map()

for (const entry of entries) {
  if (!entry.text) {
    continue
  }

  const shared = texts.get(entry.text)

  if (shared) {
    shared.push(entry)
  } else {
    texts.set(entry.text, [entry])
  }
}

const sharedGroups = [...texts.entries()].sort(([leftText, left], [rightText, right]) => {
  const leftLicense = left.map((entry) => entry.license).join(', ')
  const rightLicense = right.map((entry) => entry.license).join(', ')

  return (
    leftLicense.localeCompare(rightLicense) ||
    left[0].name.localeCompare(right[0].name) ||
    leftText.localeCompare(rightText)
  )
})

const lines = [
  '# Third-Party Licenses',
  '',
  'Pilot bundles the third-party packages listed below. Each license identifier is the one declared by the package; where the package ships a license file, its full text is reproduced.',
  '',
  'Generated from the production dependency tree by `scripts/third-party-licenses.mjs`; run `pnpm licenses:generate` to update. Do not edit by hand.',
  '',
  '## Packages',
  '',
]

for (const entry of entries) {
  lines.push(`- ${byName(entry)} — ${entry.license}`)
}

lines.push('', '## License texts', '')

for (const [text, sharers] of sharedGroups) {
  const licenses = [...new Set(sharers.map((entry) => entry.license))].join(', ')
  const [first, ...rest] = sharers
  const heading = rest.length
    ? `${licenses} — ${byName(first)} and ${rest.length} more`
    : `${licenses} — ${byName(first)}`

  lines.push(`### ${heading}`, '')

  if (rest.length) {
    lines.push('Used by:', '')

    for (const entry of sharers) {
      lines.push(`- ${byName(entry)}`)
    }

    lines.push('')
  }

  lines.push('```text', text, '```', '')
}

const withoutText = entries.filter((entry) => !entry.text)

if (withoutText.length) {
  lines.push('## Packages without a bundled license text', '')
  lines.push(
    'These packages declare a license but publish no license file inside the package, so only the identifier and author are reproduced.',
    '',
  )

  for (const entry of withoutText) {
    const author = entry.author ? ` (${entry.author})` : ''

    lines.push(`- ${byName(entry)} — ${entry.license}${author}`)
  }

  lines.push('')
}

writeFileSync(target, `${lines.join('\n').trimEnd()}\n`, 'utf8')
console.log(`wrote ${entries.length} packages to ${target}`)
