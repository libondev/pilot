import { Command } from 'commander'
import process from 'node:process'
import { registerHooksCommands } from './commands/hooks.js'
import { registerSettingsCommands } from './commands/settings.js'
import { registerSetupCommand } from './commands/setup.js'

const program = new Command('pilot')

program.description('Configure Pilot from the terminal')

registerSettingsCommands(program)
registerHooksCommands(program)
registerSetupCommand(program)

try {
  // Pass user args explicitly: commander otherwise reads process.versions.electron and keeps the
  // entry path as the command name
  program.parse(process.argv.slice(2), { from: 'user' })
} catch (error) {
  // commander reports its own argument errors and exits; this only sees what an action throws
  console.error(
    `"pilot ${process.argv.slice(2).join(' ')}" failed: ${error instanceof Error ? error.message : String(error)}`,
  )
  process.exit(1)
}
