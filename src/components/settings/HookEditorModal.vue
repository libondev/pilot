<script setup lang="ts">
import type { HookEvent, HookMatcherGroup } from '../../../shared/hooks/types.js'
import { computed, ref, shallowRef, watch } from 'vue'
import { isHookHandlerComplete } from '../../../shared/hooks/fields.js'
import HooksForm from './HooksForm.vue'

type Draft = { event: HookEvent; group: HookMatcherGroup }

const cloneDraft = (value: Draft): Draft => JSON.parse(JSON.stringify(value)) as Draft

const props = defineProps<{ value: Draft; isNew?: boolean }>()
const open = defineModel<boolean>({ required: true })
const emit = defineEmits<{ save: [draft: Draft] }>()
const { t } = useI18n()

const draft = ref<Draft>(cloneDraft(props.value))
const error = shallowRef('')

const invalid = computed(
  () =>
    draft.value.group.hooks.length === 0 ||
    draft.value.group.hooks.some((handler) => !isHookHandlerComplete(handler)),
)

watch(
  () => props.value,
  (value) => {
    draft.value = cloneDraft(value)
    error.value = ''
  },
  { deep: true },
)

const save = () => {
  if (invalid.value) {
    error.value = t('settings.hooks.form.invalid')
    return
  }

  error.value = ''
  emit('save', cloneDraft(draft.value))
  open.value = false
}
</script>

<template>
  <PModal
    v-model="open"
    closeable
    width="48rem"
    :heading="t(`settings.hooks.form.${isNew ? 'addTitle' : 'editTitle'}`)"
    :close-on-outside-click="false"
  >
    <div class="max-h-[70vh] overflow-y-auto p-1">
      <p class="mbe-2 text-xs text-foreground-secondary">
        {{ t('settings.hooks.form.requiredHint') }}
      </p>
      <PAlert v-if="error" variant="error" :text="error" class="mbe-2" />
      <HooksForm v-model="draft" />
    </div>

    <template #footer>
      <PButton @click="open = false">{{ t('settings.hooks.form.cancel') }}</PButton>
      <PButton variant="primary" @click="save">{{ t('settings.hooks.form.save') }}</PButton>
    </template>
  </PModal>
</template>
