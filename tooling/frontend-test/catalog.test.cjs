const assert = require('node:assert/strict')
const { existsSync, readFileSync } = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const { mini, setupWx, page, tap, success } = require('./helpers.cjs')

const material = { id: 'example-guide', title: '接口调试指南', format: 'pdf', pageCount: 3 }

test('入口注册公开检索和个人资料空间页面，每页源码与配置齐全', () => {
  const app = JSON.parse(readFileSync(path.join(mini, 'app.json'), 'utf8'))
  assert.deepEqual(app.pages, ['ask', 'catalog', 'material', 'search', 'source', 'favorites', 'library', 'document', 'evidence', 'settings']
    .map(name => `pages/${name}/index`))
  for (const route of app.pages) {
    for (const ext of ['js', 'json', 'wxml', 'wxss']) assert(existsSync(path.join(mini, `${route}.${ext}`)))
  }
})

test('资料库按接口返回显示资料，并导航至详情、搜索和收藏', async () => {
  const wx = setupWx(request => success(request, [material]))
  const catalog = page('catalog')
  await catalog.onLoad()
  assert.equal(wx.requests[0].url, 'http://test.school/api/materials')
  assert.deepEqual(catalog.data.materials, [material])
  catalog.openMaterial(tap({ id: material.id }))
  catalog.openSearch()
  catalog.openFavorites()
  catalog.openLibrary()
  catalog.openAsk()
  catalog.openSettings()
  assert.deepEqual(wx.routes, [
    '/pages/material/index?id=example-guide', '/pages/search/index', '/pages/favorites/index',
    '/pages/library/index', '/pages/ask/index', '/pages/settings/index',
  ])
})

test('资料列表断网显示错误，重试后恢复', async () => {
  let disconnected = true
  const wx = setupWx(request => disconnected ? request.fail() : success(request, [material]))
  const catalog = page('catalog')
  await catalog.onLoad()
  assert.match(catalog.data.error, /连接服务失败/)
  assert.equal(catalog.data.loading, false)
  disconnected = false
  await catalog.loadMaterials()
  assert.equal(catalog.data.error, '')
  assert.equal(catalog.data.materials.length, 1)
  assert.equal(wx.requests.length, 2)
})

test('详情页打开指定原文，翻页重新请求该页并保留字面文本', async () => {
  const sourceText = '先查看合法域名。\n再检查服务访问地址。'
  const wx = setupWx(request => {
    const match = request.url.match(/\/pages\/(\d+)$/)
    if (match) success(request, { materialId: material.id, title: material.title, page: Number(match[1]), text: sourceText })
    else success(request, material)
  })
  const detail = page('material')
  await detail.onLoad({ id: material.id })
  assert.deepEqual(detail.data.pages.map(item => item.number), [1, 2, 3])
  detail.openPage(tap({ page: 2 }))
  assert.equal(wx.routes[0], '/pages/source/index?id=example-guide&page=2')
  const source = page('source')
  await source.onLoad({ id: material.id, page: '2' })
  assert.equal(source.data.source.text, sourceText)
  assert.equal(source.data.source.page, 2)
  await source.changePage(tap({ delta: '1' }))
  assert.equal(source.data.source.page, 3)
  assert.equal(wx.requests.at(-1).url, 'http://test.school/api/materials/example-guide/pages/3')
  await source.changePage(tap({ delta: '1' }))
  assert.match(source.data.error, /超出资料范围/)
  assert.equal(source.data.source.page, 3)
})
