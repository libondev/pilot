import { z } from 'zod'

/**
 * A `/` command: a markdown file whose body becomes the user message. Arguments typed after the name
 * fill the body's bash-style placeholders, so a fixed workflow is one word in the composer.
 *
 * `source` is where the file was found, which is also its precedence: workspace beats global, and an
 * imported source is the weakest. Shown in the dropdown and the settings page, because a precedence
 * nobody can see is a precedence that reads like a bug.
 */
export type CommandScope = 'global' | 'workspace' | 'imported'

export type CommandTemplate = {
  name: string
  description: string
  content: string
  path: string
  source: CommandScope
}

/** A template source the user imported — a directory of templates or a single file — plus its switch. */
export type CommandSourceEntry = {
  path: string
  enabled: boolean
}

/** What the settings page needs per row: which commands a source holds, or why it holds none. */
export type CommandSourceInfo = {
  path: string
  names: string[]
  error?: string
}

const entrySchema = z.object({ path: z.string().min(1), enabled: z.boolean() })

/** Same rules as the skill list: a broken entry is dropped, a repeated path keeps its first. */
export const parseCommandSources = (value: unknown): CommandSourceEntry[] => {
  const entries: CommandSourceEntry[] = []

  if (!Array.isArray(value)) {
    return entries
  }

  const seen = new Set<string>()

  for (const item of value) {
    const parsed = entrySchema.safeParse(item)

    if (!parsed.success || seen.has(parsed.data.path)) {
      continue
    }

    seen.add(parsed.data.path)
    entries.push({ path: parsed.data.path, enabled: parsed.data.enabled })
  }

  return entries
}

export const commandSourcesCodec = z.codec(z.array(z.any()), z.array(entrySchema), {
  decode: (raw) => parseCommandSources(raw),
  // Copied, so an array read out of reactive state never hands a proxy to the IPC clone
  encode: (value) => value.map((entry) => ({ path: entry.path, enabled: entry.enabled })),
})

/** The name a message would invoke, without its slash. */
export const commandNameOf = (value: string): string => value.replace(/^\/+/, '')

/**
 * Split an argument string the way a shell would, so a quoted phrase stays one argument. An empty
 * quoted string counts as an argument rather than as nothing.
 */
export const parseCommandArgs = (argsString: string): string[] => {
  const args: string[] = []
  let current = ''
  let hasToken = false
  let quote: string | null = null

  for (const char of argsString) {
    if (quote) {
      if (char === quote) {
        quote = null
      } else {
        current += char
      }

      continue
    }

    if (char === '"' || char === "'") {
      quote = char
      hasToken = true
      continue
    }

    if (/\s/.test(char)) {
      if (hasToken) {
        args.push(current)
        current = ''
        hasToken = false
      }

      continue
    }

    current += char
    hasToken = true
  }

  if (hasToken) {
    args.push(current)
  }

  return args
}

const argsPhrase = (args: readonly string[]): string => args.join(' ')

/**
 * Fill a template body: `$1` / `$2` positionally, `$@` / `$ARGUMENTS` for all of them, `${2:-fallback}`
 * when one is missing, `${@:2}` / `${@:2:3}` to slice. Replacement happens on the template only, so an
 * argument that itself reads `$1` stays literal text.
 */
export const substituteArgs = (content: string, args: readonly string[]): string =>
  content.replace(
    /\$\{(\d+|ARGUMENTS|@):-([^}]*)\}|\$\{@:(\d+)(?::(\d+))?\}|\$(ARGUMENTS|@|\d+)/g,
    (
      _match: string,
      defaultTarget?: string,
      fallback?: string,
      sliceStart?: string,
      sliceLength?: string,
      simple?: string,
    ) => {
      if (defaultTarget) {
        const value =
          defaultTarget === '@' || defaultTarget === 'ARGUMENTS'
            ? argsPhrase(args)
            : args[Number.parseInt(defaultTarget, 10) - 1]

        return value ? value : (fallback ?? '')
      }

      if (sliceStart) {
        // Bash counts from 1, so 0 and 1 both mean the first argument
        const start = Math.max(Number.parseInt(sliceStart, 10) - 1, 0)

        return sliceLength
          ? args.slice(start, start + Number.parseInt(sliceLength, 10)).join(' ')
          : args.slice(start).join(' ')
      }

      if (simple === 'ARGUMENTS' || simple === '@') {
        return argsPhrase(args)
      }

      return simple ? (args[Number.parseInt(simple, 10) - 1] ?? '') : ''
    },
  )
