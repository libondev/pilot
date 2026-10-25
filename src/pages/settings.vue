<script setup lang="ts">
import type { Component } from 'vue'
import ChevronLeftIcon from '@gdsicon/vue/chevron-left'
import AdjustmentsHorizontalIcon from '~icons/tabler/adjustments-horizontal'
import PaletteIcon from '~icons/tabler/palette'
import ServerIcon from '~icons/tabler/server'
import AppearanceSection from '../components/settings/AppearanceSection.vue'
import GeneralSection from '../components/settings/GeneralSection.vue'
import ModelProvidersSection from '../components/settings/ModelProvidersSection.vue'
import { appSettingsError } from '../composables/use-app-settings.js'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()

type SectionId = 'general' | 'appearance' | 'providers'

const SECTION_IDS: SectionId[] = ['general', 'appearance', 'providers']

const sectionFromQuery = (value: unknown): SectionId =>
  SECTION_IDS.includes(value as SectionId) ? (value as SectionId) : 'general'

const active = ref<SectionId>(sectionFromQuery(route.query.section))

// The section lives in the query, so a reload (or a link to /settings?section=...) lands in place
watch(active, (value) => {
  void router.replace({ query: { ...route.query, section: value } })
})

watch(
  () => route.query.section,
  (value) => {
    active.value = sectionFromQuery(value)
  },
)

const sectionViews: Record<SectionId, Component> = {
  general: GeneralSection,
  appearance: AppearanceSection,
  providers: ModelProvidersSection,
}

const sectionIcons: Record<SectionId, Component> = {
  general: AdjustmentsHorizontalIcon,
  appearance: PaletteIcon,
  providers: ServerIcon,
}

const iconFor = (value: unknown) => sectionIcons[sectionFromQuery(value)]

const navOptions = computed(() => [
  {
    type: 'group' as const,
    label: t('settings.nav.basics'),
    options: [
      { value: 'general', label: t('settings.sections.general.title') },
      { value: 'appearance', label: t('settings.sections.appearance.title') },
    ],
  },
  {
    type: 'group' as const,
    label: t('settings.nav.models'),
    options: [{ value: 'providers', label: t('settings.providers.title') }],
  },
])
</script>

<template>
  <section class="flex size-full min-h-0 w-full">
    <aside class="flex w-60 shrink-0 flex-col bg-background-200">
      <div class="border-b p-2">
        <PLinkButton href="/" variant="ghost" class="-mx-2">
          <template #prefix>
            <ChevronLeftIcon />
          </template>

          {{ t('settings.backHome') }}
        </PLinkButton>
      </div>

      <PList
        v-model="active"
        :options="navOptions"
        class="min-h-0 flex-1 bg-background-200!"
        item-class="pe-2! data-[checked=true]:bg-gray-alpha-100 [&_.pxd-list-item--checked]:hidden"
      >
        <template #item="{ item }">
          <span class="flex min-w-0 items-center gap-2">
            <component :is="iconFor(item.value)" class="size-4 shrink-0" />

            <span class="truncate text-sm">{{ item.label }}</span>
          </span>
        </template>
      </PList>
    </aside>

    <div class="min-h-0 flex-1 overflow-y-auto">
      <div class="mx-auto w-full max-w-3xl space-y-6 px-6 py-6">
        <component :is="sectionViews[active]" />

        <PNote v-if="appSettingsError" variant="error" :text="appSettingsError" />
      </div>
    </div>
  </section>
</template>

<route lang="yaml">
meta:
  layout: false
</route>
