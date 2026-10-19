<script setup lang="ts">
const { t } = useI18n()
</script>

<template>
  <p class="p-4 flex items-center gap-2">{{ t('hint') }}</p>
</template>

<i18n lang="json">
{
  "en": {
    "hint": "Edit page and save to reload"
  },
  "zh-CN": {
    "hint": "编辑页面并保存，即可重新加载"
  }
}
</i18n>
