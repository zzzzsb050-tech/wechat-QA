const assert = require('node:assert/strict')
const test = require('node:test')

async function setup() {
  const { bindKeyboardDismissal } = await import('../preview/keyboard.mjs')
  const listeners = new Map()
  const root = { addEventListener: (name, handler) => listeners.set(name, handler) }
  const keyboard = { hidden: true }
  bindKeyboardDismissal(root, keyboard, () => { keyboard.hidden = true })
  return {
    keyboard,
    dispatch(name, inside, detail = 1) {
      listeners.get(name)({ detail, target: { closest: () => inside } })
    },
  }
}

test('聚焦打开键盘后，即使布局变化使点击落点移到外部，也保留键盘', async () => {
  const { keyboard, dispatch } = await setup()
  dispatch('pointerdown', true)
  keyboard.hidden = false
  dispatch('click', false)
  assert.equal(keyboard.hidden, false)

  dispatch('pointerdown', false)
  assert.equal(keyboard.hidden, false)
  dispatch('click', false)
  assert.equal(keyboard.hidden, true)
})

test('输入区内部点击保留键盘，取消手势和键盘激活不沿用旧落点', async () => {
  const { keyboard, dispatch } = await setup()
  keyboard.hidden = false
  dispatch('pointerdown', true)
  dispatch('click', true)
  assert.equal(keyboard.hidden, false)

  dispatch('pointerdown', true)
  dispatch('pointercancel', false)
  dispatch('click', false)
  assert.equal(keyboard.hidden, true)

  keyboard.hidden = false
  dispatch('pointerdown', true)
  dispatch('click', false, 0)
  assert.equal(keyboard.hidden, true)
})
