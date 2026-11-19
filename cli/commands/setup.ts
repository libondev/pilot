import type { Command } from 'commander'
import { requestSetup } from '../../shared/hooks/setup.js'

export const registerSetupCommand = (program: Command) => {
  program
    .command('setup')
    .description('Run the configured Setup hooks in the open app')
    .action(() => {
      requestSetup()
      console.log('Setup hooks requested')
    })
}
