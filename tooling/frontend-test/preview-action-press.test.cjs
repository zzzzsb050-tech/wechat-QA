const assert = require('node:assert/strict')
const { setTimeout: wait } = require('node:timers/promises')
const test = require('node:test')

test('触屏按下立即显示反馈，松开后清除，重复按压不会被上一次计时清除', async () => {
  const { bindTouchButtonFeedback } = await import('../preview/action-press.mjs')
  const listeners = new Map()
  const root = { addEventListener: (type, handler) => listeners.set(type, handler) }
  const classes = new Set()
  const button = {
    classList: { add: name => classes.add(name), remove: name => classes.delete(name) },
    getAttribute: () => '20',
  }
  const touch = { pointerType: 'touch', isPrimary: true, pointerId: 1, target: { closest: () => button } }
  const send = (type, data) => listeners.get(type)({ type, ...touch, ...data })
  const isPressed = () => classes.has('action-pressed')

  bindTouchButtonFeedback(root)
  send('pointerdown', { pointerType: 'mouse' })
  assert.equal(isPressed(), false)
  send('pointerdown', { target: { closest: () => null } })
  assert.equal(isPressed(), false)

  send('pointerdown')
  assert.equal(isPressed(), true)
  send('pointerup')
  assert.equal(isPressed(), true)
  send('pointerdown')
  await wait(35)
  assert.equal(isPressed(), true)
  send('pointercancel')
  assert.equal(isPressed(), false)

  send('pointerdown')
  send('pointerup')
  await wait(35)
  assert.equal(isPressed(), false)
})
