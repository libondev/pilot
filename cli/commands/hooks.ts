import type { HookInput } from '../../shared/hooks/types.js'
import type { Command } from 'commander'
import path from 'node:path'
import { capHookOutput } from '../../electron/main/hooks/output.js'
import { runHookHandler } from '../../electron/main/hooks/runner.js'
import { isRecord } from '../../shared/core/guards.js'
import { hooksFile, ifMatches, readHooks } from '../../shared/hooks/config.js'
import { isHookEvent } from '../../shared/hooks/types.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { readSettings, updateSettings } from '../../shared/settings/settings.js'

const printConfig = (verbose: boolean) => {
  const { config, warnings } = readHooks()

  for (const [event, groups] of Object.entries(config.hooks)) {
    for (const group of groups) {
      for (const handler of group.hooks) {
        const detail = verbose ? ` ${JSON.stringify(handler)}` : ''

        console.log(`${group.id}\t${event}\t${group.matcher ?? '*'}\t${handler.type}${detail}`)
      }
    }
  }

  for (const warning of warnings) {
    console.warn(`warning: ${warning}`)
  }
}

export const registerHooksCommands = (program: Command) => {
  const hooks = program.command('hooks').description('Inspect and validate hook configuration')

  hooks
    .command('list')
    .option('-v, --verbose', 'print the whole handler')
    .description('Print every configured hook')
    .action((options: { verbose?: boolean }) => printConfig(options.verbose === true))

  hooks
    .command('path')
    .description('Print the user hooks file path')
    .action(() => console.log(hooksFile()))

  hooks
    .command('validate')
    .description('Parse hooks.json and report invalid entries')
    .action(() => {
      const { warnings } = readHooks()

      if (!warnings.length) {
        console.log('hooks.json is valid')
        return
      }

      for (const warning of warnings) {
        console.warn(warning)
      }
      process.exitCode = 1
    })

  hooks
    .command('enable')
    .description('Turn all hooks on')
    .action(() => updateSettings({ [settingsKeys.hooks.enabled]: true }))

  hooks
    .command('disable')
    .description('Turn all hooks off without deleting them')
    .action(() => updateSettings({ [settingsKeys.hooks.enabled]: false }))

  hooks
    .command('trust')
    .argument('<root>', 'absolute workspace folder')
    .description('Allow project hooks in one workspace')
    .action((root: string) => {
      const current = readSettings()[settingsKeys.hooks.trustedWorkspaces]
      const trusted = new Set(
        Array.isArray(current)
          ? current.filter((item): item is string => typeof item === 'string')
          : [],
      )

      trusted.add(path.resolve(root))
      updateSettings({ [settingsKeys.hooks.trustedWorkspaces]: [...trusted] })
    })

  hooks
    .command('test')
    .argument('<id>', 'matcher group id printed by list --verbose')
    .option('--event <event>', 'hook event name', 'PreToolUse')
    .option('--input <json>', 'sample stdin JSON', '{}')
    .option('--handler <index>', 'which handler of the group to run', '0')
    .description('Try one saved handler against a sample input')
    .action(async (id: string, options: { event: string; input: string; handler: string }) => {
      let sample: Record<string, unknown> = {}

      try {
        sample = JSON.parse(options.input) as Record<string, unknown>
      } catch {
        console.error('The sample input is not valid JSON')
        process.exitCode = 1
        return
      }

      if (!isHookEvent(options.event)) {
        console.error(`Unknown hook event: ${options.event}`)
        process.exitCode = 1
        return
      }

      const input: HookInput = {
        hook_event_name: options.event,
        session_id: 'cli-test',
        cwd: process.cwd(),
        ...sample,
      }
      const found = Object.values(readHooks().config.hooks)
        .flat()
        .find((group) => group.id === id)

      if (!found || !found.hooks.length) {
        console.error(`No saved hook matches "${id}"`)
        process.exitCode = 1
        return
      }

      const requested = Number.parseInt(options.handler, 10)
      const index = Number.isInteger(requested) && requested >= 0 ? requested : 0
      const handler = found.hooks[index]

      if (!handler) {
        console.error(`"${id}" has no handler ${index}`)
        process.exitCode = 1
        return
      }

      // The GUI runs the handler and lets the matcher decide; a CLI that skips `if` answers a
      // different question than the one the user asked
      const toolName = [sample.tool_name_raw, sample.tool_name].find(
        (value): value is string => typeof value === 'string',
      )
      const args = isRecord(sample.tool_input) ? sample.tool_input : {}

      if (!ifMatches(handler.if, toolName ?? '', args)) {
        console.log(`Handler ${index} does not apply to this input (if: ${handler.if})`)
        return
      }

      const result = await runHookHandler(input, handler, 'user', {
        signal: new AbortController().signal,
        sessionId: '',
        cwd: process.cwd(),
      })

      console.log(JSON.stringify(capHookOutput(result, input.session_id), null, 2))
    })
}
