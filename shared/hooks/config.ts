import type { HookConfig, HookEvent, HookMatcherGroup, HookSource } from './types.js'
// Shared storage only: the CLI and both Electron processes read the same file without an IPC hop.
import { parse, type ParseError } from 'jsonc-parser'
import { dataPath, patchJsonFile, readJson, type JsonChange } from '../storage/json-file.js'
import { emptyHooksConfig, parseHooksFile, type ParsedHooks } from './config-schema.js'

export const hooksFile = () => dataPath('hooks.json')

export const readHooks = (): ParsedHooks => parseHooksFile(readJson<unknown>(hooksFile()))

export const readHooksAt = (file: string, source: HookSource): ParsedHooks =>
  parseHooksFile(readJson<unknown>(file), source)

export const parseHooksText = (text: string, source: HookSource): ParsedHooks => {
  const errors: ParseError[] = []
  const value = parse(text, errors, { allowTrailingComma: true }) as unknown

  if (errors.length) {
    throw new Error(`invalid JSON at offset ${errors[0]!.offset}`)
  }

  return parseHooksFile(value, source)
}

export const saveHooks = (config: HookConfig) => {
  const changes: JsonChange[] = [
    [['version'], config.version],
    [['hooks'], config.hooks],
  ]

  patchJsonFile(hooksFile(), changes)
}

type HooksSource = { source: HookSource; config: HookConfig }

const stableKey = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `[${value.map(stableKey).join(',')}]`
  }

  if (typeof value === 'object' && value !== null) {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableKey(item)}`)
      .join(',')}}`
  }

  return JSON.stringify(value) ?? 'null'
}

/**
 * Layers append rather than replace. Deduplication is scoped to one event and one matcher, so the
 * same script for two events or two matchers is two hooks.
 */
export const mergeHookSources = (sources: readonly HooksSource[]): HookConfig => {
  const merged: HookConfig = emptyHooksConfig()
  const seen = new Set<string>()

  for (const { config, source } of sources) {
    for (const [event, groups] of Object.entries(config.hooks) as [
      HookEvent,
      HookMatcherGroup[],
    ][]) {
      const kept: HookMatcherGroup[] = []

      for (const group of groups) {
        const handlers = group.hooks.filter((handler) => {
          const key = `${event}\u0000${group.matcher ?? ''}\u0000${stableKey(handler)}`

          if (seen.has(key)) {
            return false
          }

          seen.add(key)
          return true
        })

        if (handlers.length) {
          kept.push({ ...group, source, hooks: handlers })
        }
      }

      if (kept.length) {
        merged.hooks[event] = [...(merged.hooks[event] ?? []), ...kept]
      }
    }
  }

  return merged
}

type CompiledMatcher =
  | { kind: 'all' }
  | { kind: 'exact'; values: readonly string[] }
  | { kind: 'regex'; regex: RegExp }

const exactOnly = /^[A-Za-z0-9_ ,|-]*$/

export const compileMatcher = (matcher?: string): CompiledMatcher => {
  if (!matcher || matcher === '*') {
    return { kind: 'all' }
  }

  if (exactOnly.test(matcher)) {
    return {
      kind: 'exact',
      values: matcher
        .split(/[|,]/)
        .map((value) => value.trim())
        .filter(Boolean),
    }
  }

  try {
    return { kind: 'regex', regex: new RegExp(matcher) }
  } catch {
    return { kind: 'exact', values: [matcher] }
  }
}

export const matcherMatches = (matcher: CompiledMatcher, ...values: readonly string[]): boolean => {
  if (matcher.kind === 'all') {
    return true
  }

  if (matcher.kind === 'exact') {
    return values.some((value) => matcher.values.includes(value))
  }

  return values.some((value) => {
    matcher.regex.lastIndex = 0
    return matcher.regex.test(value)
  })
}

const globToRegExp = (pattern: string) => {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  const body = escaped
    .replace(/\*\*/g, '__DOUBLE_STAR__')
    .replace(/\*/g, '[^/]*')
    .replace(/__DOUBLE_STAR__/g, '.*')
  return new RegExp(`^${body.replace(/\?/g, '[^/]')}$`)
}

type IfRule = { tool: string; pattern: string }

/** One permission-rule shape: `Tool(pattern)`. Anything else is a no-match, not a parse error. */
const parseIfRule = (rule: string): IfRule | null => {
  const matched = /^([A-Za-z_][\w-]*)\((.*)\)$/.exec(rule.trim())
  return matched ? { tool: matched[1], pattern: matched[2] } : null
}

const subcommandsOf = (command: string): string[] =>
  command
    .split(/&&|\|\||;|\|/)
    .flatMap((piece) => {
      const trimmed = piece.trim()
      const nested = [...trimmed.matchAll(/[$]\(([^)]*)\)|`([^`]*)`/g)].flatMap((match) =>
        (match[1] ?? match[2] ?? '').split(/\s+/).filter(Boolean),
      )
      return [trimmed, ...nested]
    })
    .filter(Boolean)

/** Best-effort filter: a failure to parse the command runs the hook rather than silently skipping it. */
export const ifMatches = (
  rule: string | undefined,
  name: string,
  args: Record<string, unknown>,
): boolean => {
  if (!rule) {
    return true
  }

  const parsed = parseIfRule(rule)

  if (!parsed || parsed.tool !== name) {
    return false
  }

  if (parsed.pattern === '*') {
    return true
  }

  const matcher = globToRegExp(parsed.pattern)

  if (name === 'bash') {
    const command = typeof args.command === 'string' ? args.command : ''

    if (!command) {
      return true
    }

    const pieces = subcommandsOf(command)
    const hasSubstitution = /[$]\(|`/.test(command)
    const specifiesArguments = parsed.pattern.includes(' ')

    if (hasSubstitution && specifiesArguments) {
      return true
    }

    return pieces.some((piece) => matcher.test(piece))
  }

  const path = args.path

  if (typeof path !== 'string') {
    return true
  }

  return matcher.test(path)
}
