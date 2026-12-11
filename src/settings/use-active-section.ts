import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { appSettings, setSetting } from '../composables/use-app-settings.js'
import { isSettingsSection, sectionOfEntry, type SettingsSection } from './sections.js'

// A row names its section; the nav and the open page share the query so both agree, and a reload or a
// link reopens the section that is on screen.
const named = (value: unknown): SettingsSection | undefined =>
  isSettingsSection(value) ? value : sectionOfEntry(value)

export const useActiveSettingsSection = () => {
  const route = useRoute()
  const router = useRouter()

  const active = computed<SettingsSection>(
    () => named(route.query.section) ?? appSettings.value.settingsSection,
  )

  const select = (value: unknown) => {
    const section = named(value)

    if (!section) {
      return
    }

    if (appSettings.value.settingsSection !== section) {
      void setSetting('settingsSection', section)
    }

    if (route.query.section !== section) {
      void router.replace({ query: { ...route.query, section } })
    }
  }

  return { active, select }
}
