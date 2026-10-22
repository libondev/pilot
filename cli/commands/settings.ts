import type { Command } from 'commander'
import { readSettings, settingsFile, updateSettings } from '../../shared/settings/settings.js'

export const registerSettingsCommands = (program: Command) => {
  const settings = program.command('settings').description('Read or write settings.json')

  settings
    .command('list')
    .description('Print every key=value pair')
    .action(() => {
      for (const [key, value] of Object.entries(readSettings())) {
        console.log(`${key}=${value}`)
      }
    })

  settings
    .command('get')
    .argument('<key>', 'key to read')
    .description('Print the value of one key')
    .action((key: string) => {
      console.log(readSettings()[key] ?? '')
    })

  settings
    .command('set')
    .argument('<key>', 'key to write')
    .argument('<value>', 'value to store')
    .description('Store a value')
    .action((key: string, value: string) => {
      updateSettings({ [key]: value })
      console.log(`${key}=${value}`)
    })

  settings
    .command('path')
    .description('Print the settings file path')
    .action(() => {
      console.log(settingsFile())
    })
}
