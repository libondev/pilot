import type { SkillRow } from '../../../shared/settings/skills.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { createScopedList } from './scoped-list.js'

/**
 * The skills the composer can invoke by name. They reach the model through the system prompt anyway;
 * this list exists so a skill can also be called by hand with `/name`, which is the only way the ones
 * marked as manual-only are ever used.
 *
 * The workspace goes in unnamed: only names and paths are read here, and the settings page is the
 * one that groups rows by where they came from.
 */
const list = createScopedList<SkillRow>(
  (roots) => api?.skills.list([{ id: '', name: '', roots: [...roots] }]) ?? Promise.resolve([]),
)

export const chatSkills = list.rows

export const loadChatSkills = list.read
