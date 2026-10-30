import { appSettings } from '../use-app-settings.js'

/**
 * Commands the app answers itself rather than reading from a file: `action` ones it runs here,
 * `prompt` ones it turns into a request for the model. The list lives in one place because the
 * composer offers them and the settings page lets the user switch them off.
 */

export type BuiltinKind = 'action' | 'prompt'

export type BuiltinCommand = {
  name: string
  kind: BuiltinKind
}

export const builtinCommands: readonly BuiltinCommand[] = [
  { name: 'compact', kind: 'action' },
  { name: 'refresh', kind: 'action' },
  { name: 'commit', kind: 'prompt' },
  { name: 'pull', kind: 'prompt' },
  { name: 'push', kind: 'prompt' },
]

export const builtinNamed = (name: string): BuiltinCommand | undefined =>
  builtinCommands.find((command) => command.name === name)

/** Off only when the user turned it off: an absent key keeps the command available. */
export const isBuiltinEnabled = (name: string) => appSettings.value.commandToggles[name] !== false

/**
 * The git commands become a request rather than a process this side starts: the run's own bash tool
 * is the thing that may touch the repository, with the approval rules that come with it.
 */
export const builtinMessage = (name: string, args: string): string => {
  const rest = args.trim()

  if (name === 'pull') {
    return 'Pull the latest changes from the remote (git pull).'
  }

  if (name === 'push') {
    return 'Push the current branch to its remote (git push).'
  }

  // A message the user wrote is used as-is; otherwise the repository decides the style, and
  // Conventional Commits is the fallback when its history cannot be read
  if (rest) {
    return `Commit the current changes with this message, used verbatim:\n\n${rest}\n\nStage only the files that belong to the change.`
  }

  return [
    'Write a commit message for the current changes and commit them:',
    '- look at the working tree first (git status, git diff);',
    "- read the repository's recent history (git log --oneline -20) and follow the commit-message style it shows: prefix, scope, casing and language;",
    '- if the history cannot be read or shows no consistent style, use Conventional Commits (<type>(<scope>): <summary>);',
    '- stage only the files that belong to the change, then commit with that message.',
  ].join('\n')
}
