const assert = require('node:assert/strict')
const { test } = require('node:test')
const { setupWx, page, tap, input, success } = require('./helpers.cjs')

const reference = { materialId: 'network', title: '接口调试指南', page: 2, text: '检查请求域名。' }
const material = { id: 'network', title: reference.title, pageCount: 3, format: 'pdf' }

function readReference(request) {
  success(request, request.url.endsWith('/pages/2') ? reference : material)
}

test('原文收藏后可查看、改备注、重新进入保留、打开页码并删除', async () => {
  const wx = setupWx(readReference)
  const source = page('source')
  await source.onLoad({ id: 'network', page: 2 })
  source.toggleFavorite()
  assert.equal(source.data.favorited, true)
  assert.equal(wx.toasts.at(-1), '已收藏')

  const list = page('favorites')
  list.onShow()
  assert.equal(list.data.items.length, 1)
  const key = list.data.items[0].key
  list.editFavorite(tap({ key }))
  list.onNoteInput(input('  检查 HTTPS 和请求域名  '))
  list.saveNote()
  assert.equal(list.data.items[0].note, '检查 HTTPS 和请求域名')

  const reopened = page('favorites')
  reopened.onShow()
  assert.equal(reopened.data.items[0].note, '检查 HTTPS 和请求域名')
  reopened.openSource(tap({ id: 'network', page: 2 }))
  assert.equal(wx.routes.at(-1), '/pages/source/index?id=network&page=2')
  reopened.deleteFavorite(tap({ key }))
  assert.deepEqual(reopened.data.items, [])
  source.onShow()
  assert.equal(source.data.favorited, false)
})

test('同一资料同一页重复写入只保存一条收藏', () => {
  setupWx(() => assert.fail('写本地收藏不需要请求后端'))
  const { addFavorite, listFavorites } = require('../../miniprogram/utils/favorites')
  addFavorite(reference)
  addFavorite(reference)
  assert.equal(listFavorites().length, 1)
})

test('本地写入失败提示错误，不显示收藏成功', async () => {
  const wx = setupWx(readReference)
  global.wx.setStorageSync = () => { throw new Error('设备存储不可用') }
  const source = page('source')
  await source.onLoad({ id: 'network', page: 2 })
  source.toggleFavorite()
  assert.match(source.data.favoriteError, /保存失败/)
  assert.equal(source.data.favorited, false)
  assert.deepEqual(wx.toasts, [])
})
