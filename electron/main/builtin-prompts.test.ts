import { readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
import { parseFrontmatter } from './frontmatter.js'
import { resolvedSkillsAsync } from './skill-sources.js'

const root = process.cwd()
const commandsDir = join(root, 'resources', 'builtin', 'commands')
const skillsDir = join(root, 'resources', 'builtin', 'skills')
const agentsDir = join(root, 'resources', 'builtin', 'agents')
const squadsDir = join(root, 'resources', 'builtin', 'squads')

type BuiltinEntryCopy = { name: string; description: string }

type Catalog = {
  chat: {
    builtin: Record<string, string>
    builtinAgents: Record<string, BuiltinEntryCopy>
    builtinSquads: Record<string, BuiltinEntryCopy>
  }
}

const catalogOf = (name: string) =>
  JSON.parse(readFileSync(join(root, 'src', 'locales', name), 'utf8')) as Catalog

const readMarkdownDir = (dir: string) =>
  readdirSync(dir)
    .filter((name) => name.endsWith('.md'))
    .map((name) => parseFrontmatter<Record<string, unknown>>(readFileSync(join(dir, name), 'utf8')))

const commandNames = readdirSync(commandsDir)
  .filter((name) => name.endsWith('.md'))
  .map((name) => name.slice(0, -'.md'.length))

const loadedSkills = await resolvedSkillsAsync([[{ path: skillsDir }]])
const builtinAgents = readMarkdownDir(agentsDir)
const builtinSquads = readMarkdownDir(squadsDir)

describe('builtin commands', () => {
  it('parses each file and gives it a name and a description', () => {
    for (const file of commandNames) {
      const parsed = parseFrontmatter<Record<string, unknown>>(
        readFileSync(join(commandsDir, `${file}.md`), 'utf8'),
      )

      const description = parsed.frontmatter.description

      expect(parsed.frontmatter.name).toBe(file)
      expect(typeof description === 'string' && description.trim() !== '').toBe(true)
      expect(parsed.body.trim()).not.toBe('')
    }
  })
})

describe('builtin skills', () => {
  it('loads every SKILL.md with a valid name and description', () => {
    expect(loadedSkills.map((skill) => skill.name)).toContain('customizations')

    for (const skill of loadedSkills) {
      expect(skill.name).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
      expect(skill.name).toBe(basename(dirname(skill.path)))
      expect(skill.description.trim()).not.toBe('')
    }
  })
})

describe('customization examples', () => {
  it('parses the command, skill and agent templates', () => {
    const examples = join(skillsDir, 'customizations', 'examples')
    const command = parseFrontmatter<Record<string, unknown>>(
      readFileSync(join(examples, 'command.md'), 'utf8'),
    )
    const skill = parseFrontmatter<Record<string, unknown>>(
      readFileSync(join(examples, 'SKILL.md'), 'utf8'),
    )
    const agent = parseFrontmatter<Record<string, unknown>>(
      readFileSync(join(examples, 'agent.md'), 'utf8'),
    )

    expect(command.frontmatter.name).toBe('review')
    expect(skill.frontmatter.name).toBe('data-migrations')
    expect(agent.frontmatter.id).toBe('doc-reviewer')
    expect(builtinAgents.map((entry) => entry.frontmatter.id)).not.toContain(agent.frontmatter.id)
    expect(String(agent.frontmatter.tools)).toContain('read')
  })
})

describe('builtin translations', () => {
  it('names every builtin command and skill in both catalogs', () => {
    const en = catalogOf('en.json').chat.builtin
    const zh = catalogOf('zh-CN.json').chat.builtin
    const names = [...commandNames, ...loadedSkills.map((skill) => skill.name)]

    for (const name of names) {
      expect(en[name]).toBeTruthy()
      expect(zh[name]).toBeTruthy()
    }
  })

  it('names and matches every builtin agent and squad in both catalogs', () => {
    const en = catalogOf('en.json').chat
    const zh = catalogOf('zh-CN.json').chat

    for (const entry of builtinAgents) {
      const id = String(entry.frontmatter.id)
      expect(en.builtinAgents[id]).toEqual({
        name: entry.frontmatter.name,
        description: entry.frontmatter.description,
      })
      expect(zh.builtinAgents[id]?.name?.trim()).toBeTruthy()
      expect(zh.builtinAgents[id]?.description?.trim()).toBeTruthy()
    }

    for (const entry of builtinSquads) {
      const id = String(entry.frontmatter.id)
      expect(en.builtinSquads[id]).toEqual({
        name: entry.frontmatter.name,
        description: entry.frontmatter.description,
      })
      expect(zh.builtinSquads[id]?.name?.trim()).toBeTruthy()
      expect(zh.builtinSquads[id]?.description?.trim()).toBeTruthy()
    }
  })
})
