import type { Component } from 'vue'
import { defineAsyncComponent } from 'vue'
import AsyncViewError from './AsyncViewError.vue'
import AsyncViewLoading from './AsyncViewLoading.vue'

export type AsyncViewLoader = () => Promise<Component>

// Wraps a lazy view with a shared loading spinner and a retryable error state, so an area that
// renders an async component never sits blank while its chunk loads
export const asyncView = (loader: AsyncViewLoader) =>
  defineAsyncComponent({
    loader,
    loadingComponent: AsyncViewLoading,
    errorComponent: AsyncViewError,
    // Chunk loads are usually short, but a blank frame in between still looks broken
    delay: 0,
  })
