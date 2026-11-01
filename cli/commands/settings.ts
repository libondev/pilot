import type { SettingsValue } from '../../shared/settings/settings-schema.js'
import type { Command } from 'commander'
import { readSettings, settingsFile, updateSettings } from '../../shared/settings/settings.js'

const parseValue = (raw: string): SettingsValue => {
  try {
    return JSON.parse(raw) as SettingsValue
  } catch {
    return raw
  }
}

export const registerSettingsCommands = (program: Command) => {
  const settings = program.command('settings').description('Read or write settings.json')

  settings
    .command('list')
    .description('Print every key=value pair')
    .action(() => {
      for (const [key, value] of Object.entries(readSettings())) {
        console.log(`${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`)
      }
    })

  settings
    .command('get')
    .argument('<key>', 'key to read')
    .description('Print the value of one key')
    .action((key: string) => {
      const value = readSettings()[key]

      console.log(
        typeof value === 'string' || value === undefined ? (value ?? '') : JSON.stringify(value),
      )
    })

  settings
    .command('set')
    .argument('<key>', 'key to write')
    .argument('<value>', 'value to store')
    .description('Store a value')
    .action((key: string, raw: string) => {
      const value = parseValue(raw)

      updateSettings({ [key]: value })
      console.log(`${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`)
    })

  settings
    .command('path')
    .description('Print the settings file path')
    .action(() => {
      console.log(settingsFile())
    })
}
