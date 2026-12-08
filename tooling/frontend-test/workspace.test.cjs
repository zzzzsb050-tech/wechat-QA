const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const { mini, setupWx, page, input, success } = require('./helpers.cjs')
const { getSettings, listDocuments } = require('../../miniprogram/utils/workspace')

const provider = { id: 'deepseek', label: 'DeepSeek', base_url: 'https://example.com', default_model: 'test-model' }
const initial = { provider: provider.id, base_url: provider.base_url, model: provider.default_model, has_api_key: false }

test('并发读取时匿名资料空间仅创建一次，已有失效凭证不会触发新空间', async () => {
  let expired = false
  const sandbox = setupWx((request) => {
    if (request.url.endsWith('/api/session')) {
      success(request, { token: 'workspace-1' })
    } else {
      assert.equal(request.header.Authorization, 'Bearer workspace-1')
      if (expired) request.success({ statusCode: 401 })
      else success(request, request.url.endsWith('/settings') ? initial : { documents: [] })
    }
  })
  await Promise.all([getSettings(), listDocuments()])
  assert.equal([...sandbox.storage.values()][0], 'workspace-1')
  expired = true
  await assert.rejects(() => listDocuments(), /凭证无效/)
  assert.equal(sandbox.requests.filter(request => request.url.endsWith('/api/session')).length, 1)
  assert.equal([...sandbox.storage.values()][0], 'workspace-1')
})

test('设置页遮盖密钥，保存才提交，并清除临时输入后使用已保存设置测试', async () => {
  const secret = 'fixture-key-never-persisted'
  let hiddenOnSave = false
  const sandbox = setupWx(request => {
    if (request.url.endsWith('/api/providers')) success(request, { providers: [provider] })
    else if (request.url.endsWith('/api/session')) success(request, { token: 'workspace-1' })
    else if (request.url.endsWith('/settings/test')) success(request, { ok: true })
    else if (request.method === 'PUT') {
      hiddenOnSave = settings.data.saving
      assert.deepEqual(request.data, { provider: 'deepseek', model: 'test-model', api_key: secret })
      assert.equal(request.header.Authorization, 'Bearer workspace-1')
      success(request, { ...initial, has_api_key: true })
    } else success(request, initial)
  })
  const settings = page('settings')
  await settings.onLoad()
  const markup = readFileSync(path.join(mini, 'pages/settings/index.wxml'), 'utf8')
  assert.match(markup, /id="settings-key"[^>]*password="{{true}}"/)
  assert.match(markup, /wx:if="{{keyVisible && !saving && !testing}}"[^>]*id="settings-key"/)
  settings.onKeyInput(input(secret))
  assert(!JSON.stringify(settings.data).includes(secret))
  await settings.onSave()
  assert.equal(hiddenOnSave, true)
  assert.equal(settings.data.saving, false)
  assert.equal(settings.apiKeyDraft, '')
  assert.equal(settings.data.hasKey, true)
  assert(!JSON.stringify([...sandbox.storage.values()]).includes(secret))
  await settings.onTest()
  assert.match(settings.data.status, /连接成功/)
  assert.equal(sandbox.requests.at(-1).data, undefined)
  settings.onKeyInput(input('discard-on-leave'))
  settings.onHide()
  assert.equal(settings.apiKeyDraft, '')
  assert.equal(settings.data.keyVisible, false)
})
