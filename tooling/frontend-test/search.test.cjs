const assert = require('node:assert/strict')
const { test } = require('node:test')
const { setupWx, page, tap, input, success } = require('./helpers.cjs')

const query = '真机连不上'
const result = { materialId: 'network', title: '接口调试指南', page: 2, excerpt: '检查请求域名。' }

test('空白输入和只有标点的输入均提示且不会调用后端', async () => {
  const wx = setupWx(() => assert.fail('无效输入不应请求后端'))
  const search = page('search')
  search.onQueryInput(input('   '))
  await search.onSearch()
  assert.match(search.data.error, /请输入/)
  search.onQueryInput(input('？！%'))
  await search.onSearch()
  assert.match(search.data.error, /英文字母或数字/)
  assert.equal(wx.requests.length, 0)
})

test('连续提交只发一次请求，模型模式和命中页来自响应', async () => {
  let pending
  const wx = setupWx(request => { pending = request })
  const search = page('search')
  search.onQueryInput(input(` ${query} `))
  search.onExpandChange(input(true))
  const first = search.onSearch()
  await search.onSearch()
  assert.equal(wx.requests.length, 1)
  assert.equal(pending.url, 'http://test.school/api/search')
  assert.equal(pending.method, 'POST')
  assert.equal(pending.timeout, 45000)
  assert.deepEqual(pending.data, { query, expand: true })
  success(pending, { query, mode: 'expanded', terms: ['合法域名'], results: [result] })
  await first
  assert.match(search.data.modeLabel, /模型扩展/)
  assert.equal(search.data.terms, '合法域名')
  assert.equal(search.data.results[0].page, 2)
  assert.equal(search.data.loading, false)
  search.openResult(tap({ id: 'network', page: 2 }))
  assert.equal(wx.routes.at(-1), '/pages/source/index?id=network&page=2')

  search.onExpandChange(input(false))
  const ordinary = search.onSearch()
  assert.equal(pending.timeout, 12000)
  assert.deepEqual(pending.data, { query, expand: false })
  success(pending, { query, mode: 'keyword', terms: [query], results: [result] })
  await ordinary
})

test('请求失败释放提交状态，重试的模型降级和零结果可同时显示', async () => {
  let fail = true
  const wx = setupWx(request => {
    if (fail) request.fail()
    else success(request, { query, mode: 'fallback', terms: [query], results: [] })
  })
  const search = page('search')
  search.onQueryInput(input(query))
  search.onExpandChange(input(true))
  await search.onSearch()
  assert.match(search.data.error, /连接服务失败/)
  assert.equal(search.data.loading, false)
  assert.equal(search.data.hasSearched, false)
  fail = false
  await search.onSearch()
  assert.equal(wx.requests.length, 2)
  assert.equal(search.data.error, '')
  assert.equal(search.data.hasSearched, true)
  assert.match(search.data.modeLabel, /改用普通检索/)
  assert.deepEqual(search.data.results, [])
})
