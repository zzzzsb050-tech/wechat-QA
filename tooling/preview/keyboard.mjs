const keyboardArea = '#keyboard, #app input:not([type=checkbox]), #app textarea'

export function bindKeyboardDismissal(root, keyboard, hideKeyboard) {
  const isInside = target => Boolean(target.closest?.(keyboardArea))
  let startedInside = false

  root.addEventListener('pointerdown', event => {
    if (event.isPrimary !== false) startedInside = isInside(event.target)
  }, true)
  root.addEventListener('pointercancel', event => {
    if (event.isPrimary !== false) startedInside = false
  }, true)
  root.addEventListener('click', event => {
    // Showing the keyboard on focus can move the input before this click arrives.
    const inside = isInside(event.target) || (event.detail > 0 && startedInside)
    startedInside = false
    if (!keyboard.hidden && !inside) hideKeyboard()
  }, true)
}
