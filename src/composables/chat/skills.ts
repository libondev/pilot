import type { SkillRow } from '../../../shared/settings/skills.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { createScopedList } from './scoped-list.js'

/** The skills the composer can call with `/name`: the only way a manual-only skill is ever used. */
const list = createScopedList<SkillRow>(
  (roots) => api?.skills.list([{ id: '', name: '', roots: [...roots] }]) ?? Promise.resolve([]),
)

export const chatSkills = list.rows

export const loadChatSkills = list.read
