import { describe, expect, it } from 'vite-plus/test'
import { createRenderer, defineComponent } from 'vue'
import { useSectionRefresh } from './use-section-refresh.js'

const renderer = createRenderer<unknown, unknown>({
  patchProp: () => {},
  insert: () => {},
  remove: () => {},
  createElement: () => ({}),
  createText: () => ({}),
  createComment: () => ({}),
  setText: () => {},
  setElementText: () => {},
  parentNode: () => null,
  nextSibling: () => null,
  querySelector: () => null,
  setScopeId: () => {},
  insertStaticContent: () => [{}, {}],
})

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

const mountComposable = (
  deps: () => readonly unknown[],
  load: () => Promise<void>,
): ReturnType<typeof useSectionRefresh> => {
  let section!: ReturnType<typeof useSectionRefresh>

  const app = renderer.createApp(
    defineComponent({
      setup() {
        section = useSectionRefresh(deps, load)

        return () => null
      },
    }),
  )

  app.mount({})

  return section
}

const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })

  return { promise, resolve }
}

describe('useSectionRefresh', () => {
  it('coalesces triggers during a load into one rerun and keeps loading false afterwards', async () => {
    const first = deferred()
    const second = deferred()
    let loads = 0
    const load = () => {
      loads += 1

      return loads === 1 ? first.promise : second.promise
    }

    const { loading, refresh } = mountComposable(() => [], load)

    expect(loads).toBe(1)
    expect(loading.value).toBe(true)

    const during = refresh()
    void refresh()

    first.resolve()
    await flush()

    expect(loads).toBe(2)
    expect(loading.value).toBe(false)

    second.resolve()
    await during
    expect(loads).toBe(2)
  })

  it('starts a new load when triggered from a microtask after the load finished', async () => {
    const first = deferred()
    const second = deferred()
    let loads = 0
    const load = () => {
      loads += 1

      return loads === 1 ? first.promise : second.promise
    }

    const { refresh } = mountComposable(() => [], load)

    void first.promise.then(() => Promise.resolve().then(() => void refresh()))
    first.resolve()
    await flush()

    expect(loads).toBe(2)

    second.resolve()
    await flush()
  })
})
