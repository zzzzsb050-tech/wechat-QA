export function bindTouchButtonFeedback(root) {
  const active = new Map()
  const releaseTimers = new WeakMap()

  root.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'touch' || !event.isPrimary) return
    const button = event.target.closest?.('button.action-button[hover-class="action-pressed"]:not([disabled])')
    if (!button) return
    clearTimeout(releaseTimers.get(button))
    active.set(event.pointerId, button)
    button.classList.add('action-pressed')
  }, true)

  function release(event) {
    const button = active.get(event.pointerId)
    if (!button) return
    active.delete(event.pointerId)
    if (event.type === 'pointercancel') {
      button.classList.remove('action-pressed')
      return
    }
    const delay = Number(button.getAttribute('hover-stay-time')) || 0
    releaseTimers.set(button, setTimeout(() => button.classList.remove('action-pressed'), delay))
  }

  root.addEventListener('pointerup', release, true)
  root.addEventListener('pointercancel', release, true)
}
