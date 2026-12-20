import type { SettingsWorkspace } from '../../shared/settings/workspaces.js'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'
import { AppError } from '../../shared/core/app-error.js'
import { setDataDirForTest } from '../../shared/storage/json-file.js'

const enabled = process.env.PILOT_TEST_WSL === '1'
const distro = process.env.PILOT_TEST_WSL_DISTRO?.trim() || 'Ubuntu'

describe.skipIf(!enabled)('remote workspace skills integration', () => {
  const connectionId = `wsl-skills-${randomUUID()}`
  const dataHome = mkdtempSync(join(tmpdir(), 'pilot-skills-data-'))
  const sourceDir = mkdtempSync(join(tmpdir(), 'pilot-skill-source-'))
  let root = ''
  let backend: ReturnType<typeof import('./workspace/registry.js').workspaceBackend>
  let workspaceBackend: typeof import('./workspace/registry.js').workspaceBackend
  let removeWorkspaceConnection: typeof import('./workspace/registry.js').removeWorkspaceConnection
  let remoteSkillCatalog: typeof import('./skill-remote.js').remoteSkillCatalog
  let installRemoteSkills: typeof import('./skill-remote.js').installRemoteSkills
  let deleteSkill: typeof import('./skills.js').deleteSkill
  let closeChatDatabase: () => void

  const location = (path: string) => ({ connectionId, path })

  beforeAll(async () => {
    setDataDirForTest(dataHome)
    const { saveStoredConnection } = await import('../../shared/workspace/connection-store.js')
    const db = await import('../../shared/chat/chat-db.js')
    const registry = await import('./workspace/registry.js')
    const skillRemote = await import('./skill-remote.js')
    const skills = await import('./skills.js')

    closeChatDatabase = db.closeChatDatabase
    workspaceBackend = registry.workspaceBackend
    removeWorkspaceConnection = registry.removeWorkspaceConnection
    remoteSkillCatalog = skillRemote.remoteSkillCatalog
    installRemoteSkills = skillRemote.installRemoteSkills
    deleteSkill = skills.deleteSkill

    saveStoredConnection({ id: connectionId, kind: 'wsl', name: 'WSL skills', distro })
    backend = workspaceBackend(connectionId)
    const state = await registry.ensureWorkspaceConnection(connectionId)
    expect(state.state).toBe('ready')
    const home = state.state === 'ready' ? state.home : ''

    root = `${home}/.cache/pilot-skills-${randomUUID()}`
    await backend.fs.mkdir(location(root), { recursive: true })

    mkdirSync(join(sourceDir, 'assets'), { recursive: true })
    writeFileSync(
      join(sourceDir, 'SKILL.md'),
      '---\nname: remote-demo\ndescription: Remote skill install demo\n---\n\n# Remote demo\n',
      'utf8',
    )
    writeFileSync(join(sourceDir, 'assets', 'note.txt'), 'note-v1\n', 'utf8')
  }, 120_000)

  afterAll(async () => {
    await backend?.fs.remove(location(root), { recursive: true }).catch(() => undefined)
    removeWorkspaceConnection?.(connectionId)
    closeChatDatabase?.()
    setDataDirForTest(undefined)
    rmSync(dataHome, { recursive: true, force: true })
    rmSync(sourceDir, { recursive: true, force: true })
  }, 60_000)

  it('installs, overwrites and deletes a skill through the remote workspace backend', async () => {
    const catalog = await remoteSkillCatalog(sourceDir)

    expect(catalog.skills.map((skill) => skill.name)).toContain('remote-demo')

    const id = catalog.skills.find((skill) => skill.name === 'remote-demo')!.id
    const request = {
      source: sourceDir,
      ids: [id],
      scope: 'workspace' as const,
      roots: [location(root)],
    }

    await installRemoteSkills(request)

    const skillDir = `${root}/.agents/skills/remote-demo`
    const skillFile = `${skillDir}/SKILL.md`
    const noteFile = `${skillDir}/assets/note.txt`

    expect((await backend.fs.readFile(location(skillFile))).toString('utf8')).toContain(
      '# Remote demo',
    )
    expect((await backend.fs.readFile(location(noteFile))).toString('utf8')).toBe('note-v1\n')
    expect((await backend.fs.stat(location(skillFile))).mode & 0o777).toBe(0o644)

    let failure: unknown

    try {
      await installRemoteSkills(request)
    } catch (error) {
      failure = error
    }

    expect(failure).toBeInstanceOf(AppError)
    expect((failure as AppError).code).toBe('skills.exists')

    writeFileSync(join(sourceDir, 'assets', 'note.txt'), 'note-v2\n', 'utf8')
    await installRemoteSkills({ ...request, overwrite: true })

    expect((await backend.fs.readFile(location(noteFile))).toString('utf8')).toBe('note-v2\n')

    const workspace: SettingsWorkspace = {
      id: 'wsl-skills-workspace',
      name: 'WSL skills',
      roots: [root],
      locations: [location(root)],
    }

    await deleteSkill([workspace], skillFile)
    expect(await backend.fs.exists(location(skillDir))).toBe(false)
  }, 120_000)
})
