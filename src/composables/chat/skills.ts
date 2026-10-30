import type { SkillRow } from '../../../shared/settings/skills.js'
import { readonly, ref } from 'vue'
import { electronApi as api } from '../../ipc/electron-api.js'

/**
 * The skills the composer can invoke by name. They reach the model through the system prompt anyway;
 * this list exists so a skill can also be called by hand with `/name`, which is the only way the ones
 * marked as manual-only are ever used.
 */

const skills = ref<readonly SkillRow[]>([])

export const chatSkills = readonly(skills)

// A read for a workspace the user has already left must not replace the list they are looking at
let generation = 0

export const loadChatSkills = async (roots: readonly string[]) => {
  const current = (generation += 1)

  if (!api) {
    return
  }

  try {
    const rows = await api.skills.list([...roots])

    if (current === generation) {
      skills.value = rows
    }
  } catch {
    if (current === generation) {
      skills.value = []
    }
  }
}
