import type { ToolModule } from './types.js'
import { describe, expect, it } from 'vite-plus/test'
import { builtinModules } from './builtins.js'
import { findModule } from './find.js'

const modules: ToolModule[] = [...builtinModules, findModule]
const moduleOf = (name: string) => modules.find((module) => module.name === name)

describe('workspace tool guidance', () => {
  it('steers bash only to tools that are declared up front', () => {
    const guideline = moduleOf('bash')?.guideline ?? ''
    const steered = modules.filter(
      (module) => module.name !== 'bash' && guideline.includes(`\`${module.name}\``),
    )

    expect(steered.map((module) => module.name)).toEqual(
      expect.arrayContaining(['grep', 'find', 'ls', 'read']),
    )

    for (const module of steered) {
      expect(module.locked === true || module.defaultMode === 'always', module.name).toBe(true)
    }
  })
})
