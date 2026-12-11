import { watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { draftContainerOf } from './chat/drafts.js'
import { sessionById } from './chat/state.js'

/** The window title follows the open conversation; a draft or a page without one keeps the app name. */
export const useWindowTitle = () => {
  const route = useRoute()
  const { t } = useI18n()

  watchEffect(() => {
    const id = (route.params as Record<string, unknown>).id
    const title =
      typeof id === 'string' && id && !draftContainerOf(id)
        ? (sessionById.value.get(id)?.title ?? '')
        : ''

    document.title = title || t('app.name')
  })
}
