const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const { mini, setupWx, page, input, success } = require('./helpers.cjs')
const { getSettings, listDocuments, uploadDocument } = require('../../miniprogram/utils/workspace')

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

test('按后端复用工作区，地址切换中已开始的请求仍使用原服务和凭证', async () => {
  const legacyKey = 'wechat-qa:workspace:v1'
  const legacyToken = 'legacy-workspace'
  const storage = new Map([[legacyKey, legacyToken]])
  const legacyBase = 'http://127.0.0.1:8765'
  const firstBase = 'https://first.test/class'
  const secondBase = 'https://second.test/class'
  const globalData = { apiBase: ' HTTPS://FIRST.TEST:443/class/// ' }
  let heldSession
  const sandbox = setupWx(request => {
    const base = request.url.split('/api/')[0]
    if (request.url.endsWith('/api/session')) {
      assert.notEqual(base, legacyBase)
      if (base === firstBase) heldSession = request
      else success(request, { token: 'second-workspace' })
      return
    }
    const token = { [firstBase]: 'first-workspace', [secondBase]: 'second-workspace', [legacyBase]: legacyToken }[base]
    assert.equal(request.header.Authorization, `Bearer ${token}`)
    success(request, request.url.endsWith('/settings') ? initial : { documents: [] })
  }, storage)
  global.getApp = () => ({ globalData })
  let uploaded
  wx.uploadFile = options => {
    assert.equal(options.url, `${firstBase}/api/documents`)
    assert.equal(options.header.Authorization, 'Bearer first-workspace')
    uploaded = true
    options.success({ statusCode: 201, data: '{"id":"file"}' })
  }

  const firstRead = listDocuments()
  const firstUpload = uploadDocument({ name: 'notes.txt', path: 'wxfile://notes.txt' })
  globalData.apiBase = secondBase
  await getSettings()
  success(heldSession, { token: 'first-workspace' })
  await Promise.all([firstRead, firstUpload])
  assert.equal(uploaded, true)

  globalData.apiBase = firstBase
  await listDocuments()
  globalData.apiBase = legacyBase
  await listDocuments()
  assert.equal(storage.get(legacyKey), legacyToken)
  assert.equal(sandbox.requests.filter(request => request.url.endsWith('/api/session')).length, 2)
})

test('设置页遮盖密钥，保存才提交，并清除临时输入后使用已保存设置测试', async () => {
  const secret = 'fixture-key-never-persisted'.repeat(7)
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
  assert.match(markup, /id="settings-key"[^>]*password="{{true}}"[^>]*maxlength="4096"/)
  assert.match(markup, /id="settings-endpoint"[^>]*maxlength="300"/)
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

test('更换密钥保存失败后，重新输入前不会发起省略密钥的保存', async () => {
  const replacement = 'replacement-fixture'
  const saved = { ...initial, has_api_key: true }
  const updates = []
  setupWx(request => {
    if (request.url.endsWith('/api/providers')) success(request, { providers: [provider] })
    else if (request.url.endsWith('/api/session')) success(request, { token: 'workspace-1' })
    else if (request.method === 'PUT') {
      updates.push(request.data)
      if (updates.length === 1) request.fail()
      else success(request, { ...saved, model: request.data.model })
    } else success(request, saved)
  })
  const settings = page('settings')
  await settings.onLoad()
  settings.onKeyInput(input(replacement))
  await settings.onSave()
  assert.equal(settings.data.keyReentryRequired, true)
  assert.match(settings.data.error, /请重新输入 API 密钥/)
  assert.equal(settings.apiKeyDraft, '')
  settings.onHide()
  settings.onShow()
  await settings.onSave()
  assert.equal(updates.length, 1)
  assert.equal(settings.data.status, '')

  settings.onKeyInput(input(replacement))
  await settings.onSave()
  assert.deepEqual(updates.map(update => update.api_key), [replacement, replacement])
  assert.equal(settings.data.keyReentryRequired, false)
  assert.equal(settings.data.status, '设置已保存')
  assert.equal(settings.apiKeyDraft, '')

  settings.onModelInput(input('new-model'))
  await settings.onSave()
  assert.deepEqual(updates.at(-1), { provider: 'deepseek', model: 'new-model' })
})
