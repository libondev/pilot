// The JavaScript the actions run inside a page, as source strings. It runs in an isolated
// world, so the page never sees window.__pilotBrowser and a ref never outlives its page.

// A world of our own: 0 is the page's main world.
export const browserWorldId = 1001

// Everything a person could aim at; shadow DOM is not traversed.
const interactiveSelector = [
  'a[href]',
  'button',
  'input:not([type="hidden"])',
  'select',
  'textarea',
  'summary',
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="link"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="option"]',
  '[role="combobox"]',
  '[role="searchbox"]',
  '[role="textbox"]',
  '[role="slider"]',
  '[role="treeitem"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

// Shared by every script: the same store, the same ref-not-found sentence.
const prelude = (ref: string) => `
  const store = window.__pilotBrowser || {}
  const ref = ${JSON.stringify(ref)}
  const element = store.refs && store.refs.get(ref)
  if (!element) {
    return { ok: false, error: 'Ref ' + ref + ' is not on this page any more: take a snapshot again before acting.' }
  }
`

export const snapshotScript = (limit: number) => `(() => {
  const store = (window.__pilotBrowser = window.__pilotBrowser || {})
  store.refs = new Map()

  const clean = (value) => String(value == null ? '' : value).replace(/\\s+/g, ' ').trim()

  const visible = (element) => {
    const style = getComputedStyle(element)
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return false
    const rect = element.getBoundingClientRect()
    return rect.width >= 1 && rect.height >= 1
  }

  const labelOf = (element) => {
    const aria = element.getAttribute('aria-label')
    if (aria) return clean(aria)
    const labelledBy = element.getAttribute('aria-labelledby')
    if (labelledBy) {
      const text = labelledBy
        .split(/\\s+/)
        .map((id) => { const other = document.getElementById(id); return other ? other.innerText : '' })
        .join(' ')
      if (clean(text)) return clean(text)
    }
    if (element.labels && element.labels.length > 0) return clean(element.labels[0].innerText)
    const own = element.getAttribute('placeholder')
      || element.getAttribute('title')
      || element.getAttribute('alt')
      || element.innerText
      || (typeof element.value === 'string' ? element.value : '')
    return clean(own).slice(0, 120)
  }

  const stateOf = (element) => {
    const tag = element.tagName.toLowerCase()
    const type = (element.getAttribute('type') || '').toLowerCase()
    const flags = []
    if (type === 'password') flags.push('password')
    else if (typeof element.value === 'string' && element.value) flags.push('value=' + JSON.stringify(element.value.slice(0, 80)))
    if (type === 'checkbox' || type === 'radio') flags.push(element.checked ? 'checked' : 'unchecked')
    if (element.disabled) flags.push('disabled')
    if (element.readOnly) flags.push('readonly')
    if (element.required) flags.push('required')
    if (tag === 'select') flags.push('options=' + element.options.length)
    for (const name of ['aria-checked', 'aria-expanded', 'aria-pressed', 'aria-selected']) {
      const value = element.getAttribute(name)
      if (value) flags.push(name + '=' + value)
    }
    if (element.getAttribute('aria-disabled') === 'true') flags.push('aria-disabled')
    return flags.join(' ')
  }

  const lines = []
  const seen = new Set()
  let count = 0

  // Depth first, one root at a time: an open shadow root is a second tree the light DOM cannot see,
  // and a component library keeps its real controls in there
  const found = []
  const walk = (root) => {
    for (const element of root.querySelectorAll('*')) {
      if (element.matches(${JSON.stringify(interactiveSelector)})) found.push(element)
      if (element.shadowRoot) walk(element.shadowRoot)
    }
  }
  walk(document)

  for (const element of found) {
    if (count >= ${limit}) break
    if (seen.has(element) || !visible(element)) continue
    seen.add(element)
    count += 1
    const ref = 'e' + count
    store.refs.set(ref, element)
    const tag = element.tagName.toLowerCase()
    const role = element.getAttribute('role')
    const kind = role || (tag === 'input' ? (element.getAttribute('type') || 'input') : tag)
    const parts = [kind]
    const label = labelOf(element)
    if (label) parts.push('"' + label + '"')
    const state = stateOf(element)
    if (state) parts.push(state)
    if (tag === 'a') {
      const href = element.getAttribute('href')
      if (href) parts.push('href=' + href.slice(0, 160))
    }
    lines.push(ref + ' ' + parts.join(' '))
  }

  const headings = []
  for (const element of document.querySelectorAll('h1, h2, h3')) {
    const text = clean(element.innerText)
    if (!text) continue
    headings.push(element.tagName.toLowerCase() + ': ' + text.slice(0, 140))
    if (headings.length >= 30) break
  }

  return { url: location.href, title: document.title, count: count, lines: lines, headings: headings }
})()`

// What the element is, so an action can pick the right way to drive it.
export const inspectScript = (ref: string) => `(() => {
  ${prelude(ref)}
  const tag = element.tagName.toLowerCase()
  const type = (element.getAttribute('type') || '').toLowerCase()
  return {
    ok: true,
    tag: tag,
    type: type,
    select: tag === 'select',
    toggle: type === 'checkbox' || type === 'radio',
    file: type === 'file',
    editable:
      tag === 'textarea' ||
      (tag === 'input' && !['checkbox', 'radio', 'file', 'submit', 'button', 'reset', 'image'].includes(type)) ||
      element.isContentEditable === true,
    disabled: !!element.disabled || element.getAttribute('aria-disabled') === 'true',
    readOnly: !!element.readOnly,
    label: (element.getAttribute('aria-label') || element.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 100),
  }
})()`

// Marks the element so the main world can find it: the file API wants a node from there.
export const markScript = (ref: string, token: string) => `(() => {
  ${prelude(ref)}
  element.setAttribute('data-pilot-handle', ${JSON.stringify(token)})
  return { ok: true }
})()`

export const unmarkScript = (token: string) => `(() => {
  for (const element of document.querySelectorAll('[data-pilot-handle]')) {
    if (element.getAttribute('data-pilot-handle') === ${JSON.stringify(token)}) {
      element.removeAttribute('data-pilot-handle')
    }
  }
  return true
})()`

// What the input now holds.
export const filesOfScript = (ref: string) => `(() => {
  ${prelude(ref)}
  const files = element.files ? Array.from(element.files) : []
  return { count: files.length, names: files.map((file) => file.name) }
})()`

// The center of the element in CSS pixels, after scrolling it into view.
export const rectScript = (ref: string) => `(() => {
  ${prelude(ref)}
  element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
  const rect = element.getBoundingClientRect()
  if (rect.width < 1 || rect.height < 1) {
    return { ok: false, error: 'Ref ' + ref + ' has no size on screen: it may be hidden, collapsed or covered.' }
  }
  return {
    ok: true,
    x: Math.round(rect.left + rect.width / 2),
    y: Math.round(rect.top + rect.height / 2),
    disabled: !!element.disabled || element.getAttribute('aria-disabled') === 'true',
  }
})()`

// Focuses a field, optionally selecting its text so the next insert replaces it.
export const focusScript = (ref: string, clear: boolean) => `(() => {
  ${prelude(ref)}
  if (element.disabled || element.getAttribute('aria-disabled') === 'true') {
    return { ok: false, error: 'Ref ' + ref + ' is disabled.' }
  }
  element.focus()
  if (${clear}) {
    const tag = element.tagName.toLowerCase()
    if (tag === 'input' || tag === 'textarea') {
      if (typeof element.select === 'function') element.select()
    } else {
      const range = document.createRange()
      range.selectNodeContents(element)
      const selection = window.getSelection()
      if (selection) {
        selection.removeAllRanges()
        selection.addRange(range)
      }
    }
  }
  return { ok: document.activeElement === element || element.contains(document.activeElement) }
})()`

// Picks an option by value or by the text a person reads.
export const selectScript = (ref: string, value: string) => `(() => {
  ${prelude(ref)}
  if (element.tagName.toLowerCase() !== 'select') {
    return { ok: false, error: 'Ref ' + ref + ' is not a select.' }
  }
  const wanted = ${JSON.stringify(value)}
  const options = Array.from(element.options)
  const option =
    options.find((entry) => entry.value === wanted) ||
    options.find((entry) => entry.text.replace(/\\s+/g, ' ').trim().toLowerCase() === wanted.replace(/\\s+/g, ' ').trim().toLowerCase())
  if (!option) {
    return {
      ok: false,
      error: 'No option matches ' + JSON.stringify(wanted) + '. The choices are: ' +
        options.slice(0, 20).map((entry) => entry.text.replace(/\\s+/g, ' ').trim()).join(' | '),
    }
  }
  element.value = option.value
  element.dispatchEvent(new Event('input', { bubbles: true }))
  element.dispatchEvent(new Event('change', { bubbles: true }))
  return { ok: true, value: element.value }
})()`

// True while the page's text contains the needle.
export const textConditionScript = (text: string) => `(() => {
  const needle = ${JSON.stringify(text)}.replace(/\\s+/g, ' ').trim().toLowerCase()
  const haystack = (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').toLowerCase()
  return needle.length > 0 && haystack.includes(needle)
})()`

// Jumps the page to an edge.
export const scrollToScript = (where: 'top' | 'bottom') => `(() => {
  const height = Math.max(document.body ? document.body.scrollHeight : 0, document.documentElement ? document.documentElement.scrollHeight : 0)
  window.scrollTo({ top: ${where === 'top' ? 0 : 'height'}, behavior: 'instant' })
  return { top: Math.round(window.scrollY), height: Math.round(height) }
})()`

// True while the element is in the state the caller asked for; shadow roots included.
export const selectorStateScript = (
  selector: string,
  state: 'attached' | 'visible' | 'hidden',
) => `(() => {
  const needle = ${JSON.stringify(selector)}
  try { document.querySelector(needle) } catch (error) { return false }
  const search = (root) => {
    const hit = root.querySelector(needle)
    if (hit) return hit
    for (const element of root.querySelectorAll('*')) {
      if (!element.shadowRoot) continue
      const found = search(element.shadowRoot)
      if (found) return found
    }
    return null
  }
  const element = search(document)
  if (${JSON.stringify(state)} === 'attached') return element !== null
  if (!element) return ${JSON.stringify(state)} === 'hidden'
  const style = getComputedStyle(element)
  const rect = element.getBoundingClientRect()
  const visible = style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) !== 0 && rect.width >= 1 && rect.height >= 1
  return ${JSON.stringify(state)} === 'visible' ? visible : !visible
})()`

// Reports when the page was last mutated: a route change never loads a document.
export const watchScript = `(() => {
  const store = (window.__pilotBrowser = window.__pilotBrowser || {})
  if (!store.watch) {
    store.watch = { last: Date.now(), mutations: 0 }
    store.observer = new MutationObserver(() => {
      store.watch.mutations += 1
      store.watch.last = Date.now()
    })
    const root = document.documentElement || document
    store.observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true })
  }
  return { last: store.watch.last, mutations: store.watch.mutations, url: location.href }
})()`

export const elementViewportBoxScript = (ref: string) => `(() => {
  ${prelude(ref)}
  element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
  const rect = element.getBoundingClientRect()
  if (rect.width < 1 || rect.height < 1) {
    return { ok: false, error: 'Ref ' + ref + ' has no size on screen: it may be hidden, collapsed or covered.' }
  }
  const left = Math.max(0, Math.round(rect.left))
  const top = Math.max(0, Math.round(rect.top))
  const right = Math.min(window.innerWidth, Math.round(rect.right))
  const bottom = Math.min(window.innerHeight, Math.round(rect.bottom))
  return { ok: true, x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) }
})()`

// Finds the marked element from the page's own world, shadow roots included.
export const deepFindScript = (token: string) => `(() => {
  const needle = ${JSON.stringify(`[data-pilot-handle="${token}"]`)}
  const search = (root) => {
    const hit = root.querySelector(needle)
    if (hit) return hit
    for (const element of root.querySelectorAll('*')) {
      if (!element.shadowRoot) continue
      const found = search(element.shadowRoot)
      if (found) return found
    }
    return null
  }
  return search(document)
})()`

export const bodyTextScript = (limit: number) => `(() => {
  const text = (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n').trim()
  return { text: text.slice(0, ${limit}), length: text.length }
})()`
