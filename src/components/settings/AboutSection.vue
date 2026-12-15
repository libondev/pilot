<script setup lang="ts">
import { onMounted, shallowRef } from 'vue'
import { pilotRepoUrl } from '../../../shared/app/updates.js'
import { errorText } from '../../i18n/errors.js'
import { withApi } from '../../ipc/action.js'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'

const version = shallowRef('')
const checking = shallowRef(false)
const status = shallowRef<'idle' | 'failed' | 'current' | 'newer'>('idle')
const latestVersion = shallowRef('')
const releaseUrl = shallowRef('')
const error = shallowRef('')

onMounted(async () => {
  version.value = await withApi((api) => api.app.version(), '', errorText)
})

const checkUpdate = async () => {
  checking.value = true
  error.value = ''
  status.value = 'idle'

  const check = await withApi(
    (api) => api.app.checkUpdate(),
    { status: 'failed' as const },
    (cause) => {
      error.value = errorText(cause)
    },
  )

  if (check.status !== 'failed') {
    latestVersion.value = check.version
    releaseUrl.value = check.status === 'newer' ? check.url : ''
  }

  status.value = check.status
  checking.value = false
}
</script>

<template>
  <SettingsSection :title="$t('settings.sections.about.title')">
    <div class="divide-y rounded-lg border bg-background-100">
      <SettingRow :label="$t('settings.about.version.label')" :label-suffix="version">
        <PButton :loading="checking" @click="checkUpdate">
          {{ $t('settings.about.version.check') }}
        </PButton>

        <template #note>
          <PAlert v-if="error" variant="error" :text="error" />

          <PAlert
            v-else-if="status === 'failed'"
            variant="error"
            :text="$t('settings.about.version.failed')"
          />

          <PAlert
            v-else-if="status === 'current'"
            variant="success"
            :text="$t('settings.about.version.current')"
          />

          <PAlert v-else-if="status === 'newer'" variant="primary">
            {{ $t('settings.about.version.newer', { version: latestVersion }) }}

            <template #action>
              <PButton
                as="a"
                size="sm"
                variant="primary"
                :href="releaseUrl"
                target="_blank"
                rel="noreferrer"
              >
                {{ $t('settings.about.version.download') }}
              </PButton>
            </template>
          </PAlert>
        </template>
      </SettingRow>

      <SettingRow :label="$t('settings.about.repository.label')">
        <PButton as="a" variant="ghost" :href="pilotRepoUrl" target="_blank" rel="noreferrer">
          <template #prefix>
            <ITablerBrandGithub class="mt-0.5" />
          </template>

          github.com/libondev/pilot
        </PButton>
      </SettingRow>
    </div>
  </SettingsSection>
</template>
