<script setup lang="ts">
import ChatView from '../../components/chat/ChatView.vue'

const route = useRoute('/sessions/[id]')
</script>

<template>
  <ChatView :session-id="String(route.params.id)" />
</template>
