import { describe, expect, it } from 'vite-plus/test'
import { plain, unwrapForIpc } from './plain.js'

describe('plain', () => {
  it('deep-copies plain trees so later mutation does not leak', () => {
    const source = { nested: { list: [1, { two: 2 }] } }
    const copy = plain(source)

    expect(copy).toEqual(source)
    expect(copy).not.toBe(source)
    expect(copy.nested).not.toBe(source.nested)
    expect(copy.nested.list).not.toBe(source.nested.list)

    const second = source.nested.list[1] as { two: number }
    second.two = 99
    expect((copy.nested.list[1] as { two: number }).two).toBe(2)
  })

  it('keeps keys whose value is undefined', () => {
    const copy = plain({ a: undefined, b: 1 })

    expect(Object.keys(copy)).toEqual(['a', 'b'])
    expect(copy.a).toBeUndefined()
  })

  it('copies a shared reference that is not a cycle', () => {
    const shared = { x: 1 }
    const copy = plain({ left: shared, right: shared })

    expect(copy).toEqual({ left: { x: 1 }, right: { x: 1 } })
    expect(copy.left).not.toBe(copy.right)
  })

  it('throws with the path on a self-referencing object', () => {
    const cyclic: Record<string, unknown> = { name: 'root' }
    cyclic['self'] = cyclic

    expect(() => plain(cyclic)).toThrow(/cycle at value\.self/)
  })

  it('throws with the path on a cycle through an array', () => {
    const list: unknown[] = [1]
    const root = { list }
    list.push(root)

    expect(() => plain(root)).toThrow(/cycle at value\.list\[1\]/)
  })

  it('passes non-plain values through untouched', () => {
    const date = new Date()
    const fn = () => 1
    const copy = plain({ date, fn, n: null })

    expect(copy.date).toBe(date)
    expect(copy.fn).toBe(fn)
    expect(copy.n).toBeNull()
  })

  it('preserves own __proto__ keys without mutating copy prototype', () => {
    const parsed = JSON.parse('{"__proto__":{"admin":true},"x":1}') as Record<string, unknown>
    const copy = plain(parsed)

    expect(Object.getPrototypeOf(copy)).toBe(Object.prototype)
    expect(Object.prototype.hasOwnProperty.call(copy, '__proto__')).toBe(true)
    expect(copy['__proto__']).toEqual({ admin: true })
    expect(copy.x).toBe(1)
  })
})

describe('plain at the IPC boundary', () => {
  it('unwraps a Vue reactive proxy into a cloneable tree', async () => {
    const { reactive } = await import('vue')
    const state = reactive({ nested: { list: [1, { two: 2 }] } })

    const copy = plain(state)

    expect(copy).toEqual({ nested: { list: [1, { two: 2 }] } })
    expect(copy).not.toBe(state)
    expect(() => structuredClone(copy)).not.toThrow()
  })

  it('unwraps reactive Map, Set, and Date proxies into cloneable values', async () => {
    const { reactive } = await import('vue')
    const state = reactive({
      map: new Map([['a', { n: 1 }]]),
      set: new Set([{ k: 'v' }]),
      when: new Date(1700000000000),
    })

    const copy = plain(state)

    expect(copy.map).toBeInstanceOf(Map)
    expect(copy.set).toBeInstanceOf(Set)
    expect(copy.when).toBeInstanceOf(Date)
    expect(() => structuredClone(copy)).not.toThrow()
  })
})

describe('unwrapForIpc', () => {
  it('returns plain trees by reference without allocating copies', () => {
    const source = {
      nested: { list: [1, { two: 2 }] },
      map: new Map([['a', { n: 1 }]]),
      set: new Set([{ k: 'v' }]),
    }
    const result = unwrapForIpc(source)

    expect(result).toBe(source)
    expect(result.nested).toBe(source.nested)
    expect(result.nested.list).toBe(source.nested.list)
    expect(result.map).toBe(source.map)
    expect(result.set).toBe(source.set)
  })

  it('unwraps nested Vue proxies while keeping untouched siblings by reference', async () => {
    const { reactive } = await import('vue')
    const sibling = { large: 'x'.repeat(32) }
    const state = { sibling, proxy: reactive({ list: [1, { two: 2 }] }) }

    const result = unwrapForIpc(state)

    expect(result).not.toBe(state)
    expect(result.sibling).toBe(sibling)
    expect(result.proxy).toEqual({ list: [1, { two: 2 }] })
    expect(() => structuredClone(result)).not.toThrow()
  })

  it('throws with the path on cyclic graphs', () => {
    const cyclic: Record<string, unknown> = { name: 'root' }
    cyclic['self'] = cyclic

    expect(() => unwrapForIpc(cyclic)).toThrow(/cycle at value\.self/)
  })
})
