export function preventDefault(ev: Event) {
  if (typeof ev.preventDefault === 'function') {
    ev.preventDefault()
  }
}
