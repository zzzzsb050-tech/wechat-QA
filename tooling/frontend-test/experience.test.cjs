const assert = require('node:assert/strict')
const { test } = require('node:test')
const { setupWx, page, input, tap, success } = require('./helpers.cjs')
const marks = require('../../miniprogram/utils/favorites')
const { excerpt } = require('../../miniprogram/utils/documents')
const { openSection } = require('../../miniprogram/utils/chat')

const file = { id: 'd1', name: '讲义.pdf', size_bytes: 1024, chunk_count: 189, format: 'pdf' }
const other = { ...file, id: 'd2', name: '练习.csv', format: 'csv', chunk_count: 6 }
const quote = { id: 'c1', document_id: file.id, document_name: file.name, locator: '第 66 页', text: '相邻到达时间间隔服从指数分布。' }
const chunks = Array.from({ length: 189 }, (_, i) => ({
  id: 'n' + i, locator: '第 ' + (i + 1) + ' 页', text: '课堂'.repeat(120) + (i === 65 ? 'λ指数分布' : '内容'),
}))
function environment(handle, docs = [file, other], hasKey = true) {
  return setupWx(req => {
    if (req.url.endsWith('/session')) return success(req, { token: 'local-test-workspace' })
    if (req.url.endsWith('/documents')) return success(req, { documents: docs })
    if (req.url.endsWith('/settings')) return success(req, { has_api_key: hasKey, model: 'test' })
    handle(req)
  })
}

test('明确的页码或幻灯片编号忽略空格，只按位置匹配，不把正文里的目录误当出处', async () => {
  environment(req => success(req, { ...file, chunks: [
    { ...chunks[0], text: '参见第 189 页或第3张' }, chunks[188],
    { ...chunks[2], locator: '第 3 张幻灯片' }, { ...chunks[3], locator: '第 30 张幻灯片' },
  ] }))
  const doc = page('document')
  await doc.onLoad({ id: file.id })
  for (const term of ['第189页', '第 189 页', '189页', '第 0189 页']) {
    doc.onFilter(input(term))
    assert.deepEqual(doc.data.chunks.map(row => row.id), ['n188'])
  }
  for (const term of ['第3张', '3张幻灯片', '第 3 张幻灯片']) {
    doc.onFilter(input(term))
    assert.deepEqual(doc.data.chunks.map(row => row.id), ['n2'])
  }
})

test('删除必须先确认，取消、切后台和连点都不会重复删除，失败后可再次确认', async () => {
  let pending
  const { requests } = environment(req => {
    if (req.method === 'DELETE') pending = req
    else success(req, { ...file, chunks })
  })
  const doc = page('document')
  await doc.onLoad({ id: file.id })
  doc.confirmDelete()
  doc.keepDocument()
  await doc.removeDocument()
  doc.confirmDelete()
  doc.onHide()
  await doc.removeDocument()
  assert.equal(requests.filter(req => req.method === 'DELETE').length, 0)
  doc.confirmDelete()
  doc.editName()
  assert.equal(doc.data.editing, false)
  const deleting = doc.removeDocument()
  await doc.removeDocument()
  await new Promise(setImmediate)
  assert.equal(requests.filter(req => req.method === 'DELETE').length, 1)
  pending.fail({ errMsg: 'request:fail' })
  await deleting
  assert.equal(doc.data.record.id, file.id)
  assert.equal(doc.data.deleting, false)
  assert.equal(doc.data.pendingDelete, false)
  assert.ok(doc.data.error)
  doc.confirmDelete()
  assert.equal(doc.data.pendingDelete, true)
})

test('继续阅读只记一次位置，重开后可回原文，不跨文档和工作区显示，清除后不再出现', async () => {
  const docs = [file, other]
  const { storage, routes } = environment(req => success(req, quote), docs)
  wx.removeStorageSync = key => storage.delete(key)
  const reader = page('evidence')
  await reader.onLoad({ id: file.id, chunk: quote.id })
  assert.equal(reader.data.showPageHint, true)
  assert.deepEqual(storage.get('wechat-qa:reading-position:v1'), {
    documentId: file.id, chunkId: quote.id, locator: quote.locator,
  })
  const chat = page('ask')
  chat.onLoad()
  await chat.onShow()
  assert.equal(chat.data.resume.name, file.name)
  chat.continueReading()
  assert.equal(routes.at(-1), '/pages/evidence/index?id=d1&chunk=c1')
  chat.setChatScope(other.id)
  assert.equal(chat.data.resume, null)
  chat.browseScope()
  assert.equal(routes.at(-1), '/pages/document/index?id=d2')
  chat.selectAll()
  docs.shift()
  await chat.onShow()
  assert.equal(chat.data.resume, null)
  docs.push({ ...file, name: '已经改名.pdf' })
  await chat.onShow()
  assert.equal(chat.data.resume.name, '已经改名.pdf')
  chat.discardPosition()
  await chat.onShow()
  assert.equal(chat.data.resume, null)
  assert.equal(storage.has('wechat-qa:reading-position:v1'), false)
})

test('缓存写满仍可查看原文，已离开的页面迟到时不覆盖新的阅读位置', async () => {
  let pending
  const { storage } = environment(req => { pending = req })
  const old = page('evidence')
  const loading = old.onLoad({ id: file.id, chunk: quote.id })
  old.onUnload()
  await new Promise(setImmediate)
  success(pending, quote)
  await loading
  assert.equal(storage.has('wechat-qa:reading-position:v1'), false)
  wx.setStorageSync = () => { throw new Error('full') }
  const reader = page('evidence')
  const reading = reader.onLoad({ id: file.id, chunk: quote.id })
  await new Promise(setImmediate)
  success(pending, quote)
  await reading
  assert.equal(reader.data.evidence.text, quote.text)
  assert.equal(reader.data.error, '')
})

test('文件名与收藏位置的筛选兼容全半角、空格和大小写', async () => {
  const named = { ...file, name: '过程课件（上）.PDF' }
  environment(() => {}, [named])
  const library = page('library')
  await library.onShow()
  library.onFilter(input('课件 (上).pdf'))
  assert.equal(library.data.visibleDocuments.length, 1)
  marks.addEvidence(quote)
  const fav = page('favorites')
  await fav.onShow()
  for (const term of ['第66页', '第 ６６ 页', '(上)']) {
    fav.onFilter(input(term))
    assert.equal(fav.data.visible.length, 1)
  }
})

test('未配置时键盘确认搜原文，资料范围选择保留草稿，空输入和超限不请求', async () => {
  const sandbox = environment(req => success(req, { results: [quote] }), [file], false)
  const chat = page('ask')
  chat.onLoad()
  await chat.onShow()
  const before = sandbox.requests.length
  for (const value of ['', '  ', '！？', '中'.repeat(501)]) {
    chat.onQuestionInput(input(value))
    await chat.onConfirm()
    assert.match(chat.data.composerError, /请输入/)
  }
  assert.equal(sandbox.requests.length, before)
  chat.onQuestionInput(input('指数分布'))
  chat.selectRecent(tap({ id: file.id }))
  assert.equal(chat.data.focused, true)
  assert.equal(chat.data.question, '指数分布')
  await chat.onConfirm()
  assert.equal(sandbox.requests.at(-1).url, 'http://test.school/api/documents/search')
  assert.deepEqual(sandbox.requests.at(-1).data, { query: '指数分布', document_ids: ['d1'] })
  assert.equal(chat.data.turns[0].citations[0].preview.match, '指数分布')
  chat.selectAll()
  assert.equal(chat.data.scopeId, '')
})

test('模型超时后改搜原文沿用旧资料，不覆盖另一范围的新草稿，也不重复发请求', async () => {
  let pending
  const sandbox = environment(req => {
    if (req.url.endsWith('/ask')) req.fail({ errMsg: 'request:fail timeout' })
    else pending = req
  })
  const chat = page('ask')
  chat.onLoad({ id: file.id })
  await chat.onShow()
  chat.onQuestionInput(input('指数分布'))
  await chat.onAsk()
  assert.match(chat.data.turns[0].error, /超时/)
  chat.setChatScope(other.id)
  chat.onQuestionInput(input('草稿'))
  const first = chat.searchInstead(tap({ turn: 1 }))
  chat.searchInstead(tap({ turn: 1 }))
  await new Promise(setImmediate)
  assert.deepEqual(pending.data, { query: '指数分布', document_ids: [file.id] })
  success(pending, { results: [] })
  await first
  assert.equal(sandbox.requests.filter(r => r.url.endsWith('/search')).length, 1)
  assert.equal(chat.data.turns[1].status, 'no_evidence')
  assert.equal(chat.data.scopeId, other.id)
  assert.equal(chat.data.question, '草稿')
  const all = chat.searchInstead(tap({ turn: 2 }))
  await new Promise(setImmediate)
  assert.deepEqual(pending.data, { query: '指数分布' })
  success(pending, { results: [quote, quote, quote] })
  await all
  assert.equal(chat.data.scrollTarget, 'chat-reply-3')
})

test('资料删除后禁止无提示扩大重试范围，保留原问题', async () => {
  const docs = [file, other]
  const sandbox = environment(req => req.fail(), docs)
  const chat = page('ask')
  chat.onLoad({ id: file.id })
  await chat.onShow()
  chat.onQuestionInput(input('指数分布'))
  await chat.onAsk()
  docs.shift()
  await chat.onShow()
  const before = sandbox.requests.length
  assert.equal(chat.data.scopeMissing, true)
  await chat.retryTurn(tap({ turn: 1 }))
  await chat.searchInstead(tap({ turn: 1 }))
  assert.equal(sandbox.requests.length, before)
  assert.equal(chat.data.turns[0].question, '指数分布')
  assert.match(chat.data.composerError, /不可用/)
})

test('答案仅按用户点击复制，附带文档和位置，不带凭证', async () => {
  environment(req => success(req, { status: 'answered', answer: '指数分布[1]', citations: [quote] }))
  let copied
  wx.setClipboardData = ({ data }) => { copied = data }
  const chat = page('ask')
  chat.onLoad()
  await chat.onShow()
  chat.onQuestionInput(input('是什么分布'))
  await chat.onAsk()
  assert.equal(copied, undefined)
  chat.copyAnswer(tap({ turn: 1 }))
  assert.equal(copied, '指数分布[1]\n\n[1] 讲义.pdf · 第 66 页')
})

test('文内筛选定位 189 页中的指定页，末组和空结果可恢复，setData 不含全本', async () => {
  const sandbox = environment(req => success(req, { ...file, chunks }))
  const doc = page('document')
  await doc.onLoad({ id: file.id, chunk: 'n65' })
  assert.equal(doc.data.pageIndex, 10)
  assert.equal(doc.data.ranges.length, 32)
  assert.equal(doc.data.chunks.at(-1).locator, '第 66 页')
  assert.ok(JSON.stringify(doc.data).length < 3000)
  doc.changeIndex({ currentTarget: { dataset: {} }, detail: { value: '31' } })
  assert.equal(doc.data.chunks.length, 3)
  assert.equal(doc.data.chunks.at(-1).id, 'n188')
  doc.changeIndex(tap({ delta: 1 }))
  assert.equal(doc.data.pageIndex, 31)
  doc.onFilter(input('指数分布'))
  assert.equal(doc.data.matchCount, 1)
  assert.equal(doc.data.chunks[0].preview.match, '指数分布')
  doc.onFilter(input('第 181 页'))
  assert.equal(doc.data.chunks[0].id, 'n180')
  doc.onFilter(input('[不存在]'))
  assert.equal(doc.data.matchCount, 0)
  doc.clearFilter()
  assert.equal(doc.data.pageIndex, 0)
  assert.equal(doc.data.matchCount, 189)
  assert.equal(sandbox.requests.length, 2)
})

test('资料重命名拒绝路径及空值，失败保留原名和草稿，双击只发一个 PUT', async () => {
  let pending
  const sandbox = environment(req => {
    if (req.method === 'PUT') pending = req
    else success(req, { ...file, chunks })
  })
  const doc = page('document')
  await doc.onLoad({ id: file.id })
  doc.editName()
  for (const v of [' ', '.', '..', 'a/b', 'a\\b', 'a／b', 'a'.repeat(129)]) {
    doc.onNameInput(input(v))
    await doc.saveName()
    assert.ok(doc.data.nameError)
  }
  assert.equal(pending, undefined)
  doc.onNameInput(input('课件  新版.pdf'))
  const first = doc.saveName()
  await doc.saveName()
  await new Promise(setImmediate)
  assert.equal(sandbox.requests.filter(r => r.method === 'PUT').length, 1)
  assert.deepEqual(pending.data, { name: '课件 新版.pdf' })
  pending.fail()
  await first
  assert.equal(doc.data.nameDraft, '课件  新版.pdf')
  assert.equal(doc.data.record.name, file.name)
  const retry = doc.saveName()
  await new Promise(setImmediate)
  success(pending, { ...file, name: pending.data.name })
  await retry
  assert.equal(doc.data.record.name, '课件 新版.pdf')
  assert.equal(doc.data.editing, false)
  assert.equal(doc.data.chunks.length, 6)
})

test('筛选文件名和格式，清空筛选后单文件直达或明确返回全部资料', async t => {
  environment(() => assert.fail())
  const library = page('library')
  await library.onShow()
  library.onFilter(input('pDf'))
  assert.deepEqual(library.data.visibleDocuments.map(d => d.id), [file.id])
  library.onFilter(input('练习'))
  assert.equal(library.data.visibleDocuments[0].id, other.id)
  library.onFilter(input('未命名'))
  assert.equal(library.data.visibleDocuments.length, 0)
  library.clearFilter()
  assert.equal(library.data.visibleDocuments.length, 2)
  const old = global.getCurrentPages
  t.after(() => { global.getCurrentPages = old })
  const scopes = []
  global.getCurrentPages = () => [{ route: 'pages/ask/index', setChatScope: id => scopes.push(id) }, library]
  wx.navigateBack = ({ delta }) => assert.equal(delta, 1)
  library.openAsk(tap({ id: other.id }))
  library.openAsk(tap({}))
  assert.deepEqual(scopes, [other.id, ''])
})

test('摘录转义按字面量，匹配靠后的关键词，不将标点当作正则', () => {
  const line = 'A'.repeat(1000) + 'a+[0](x)<img>'
  const hit = excerpt(line, 'a+[0](x)')
  assert.equal(hit.match, 'a+[0](x)')
  assert.equal(hit.after, '<img>')
  assert.ok(hit.before.startsWith('…'))
  assert.equal(excerpt('Sample', 'sample').match, 'Sample')
  assert.equal(excerpt('Sample', 'other').after, 'Sample')
})

test('私人收藏重开、去重、改名同步、筛选备注、删除与撤销，其他空间不可见', async () => {
  const docs = [{ ...file }]
  const sandbox = environment(req => success(req, quote), docs)
  const reader = page('evidence')
  await reader.onLoad({ id: file.id, chunk: quote.id })
  reader.toggleFavorite()
  marks.addEvidence(quote)
  assert.equal(reader.data.favorited, true)
  const list = page('favorites')
  await list.onShow()
  assert.equal(list.data.items.length, 1)
  const key = list.data.items[0].key
  list.editFavorite(tap({ key }))
  list.onNoteInput(input(' 复习这个定理 '))
  list.saveNote()
  const saved = JSON.stringify([...sandbox.storage.values()])
  assert.ok(!saved.includes(quote.text) && !saved.includes(file.name))
  docs[0].name = '新版.pdf'
  const reopened = page('favorites')
  await reopened.onShow()
  assert.equal(reopened.data.items[0].title, '新版.pdf')
  reopened.onFilter(input('定理'))
  assert.equal(reopened.data.visible[0].note, '复习这个定理')
  reopened.openSource(tap({ key }))
  assert.equal(sandbox.routes.at(-1), '/pages/evidence/index?id=d1&chunk=c1')
  reopened.deleteFavorite(tap({ key }))
  assert.equal(reopened.data.items.length, 0)
  reopened.undoRemove()
  assert.equal(reopened.data.items[0].note, '复习这个定理')
  docs.length = 0
  await reopened.onShow()
  assert.equal(reopened.data.items.length, 0)
  marks.forgetDocument(file.id)
  assert.equal(marks.hasPrivateFavorites(), false)
})

test('断网只保留样例收藏，恢复后个人原文与样例均可见', async () => {
  let offline = true
  setupWx(req => {
    if (req.url.endsWith('/session')) success(req, { token: 'sample' })
    else if (offline) req.fail()
    else success(req, { documents: [file] })
  })
  marks.addFavorite({ materialId: 'example', page: 1, title: '样例' })
  marks.addEvidence(quote)
  const list = page('favorites')
  await list.onShow()
  assert.equal(list.data.unavailable, true)
  assert.deepEqual(list.data.items.map(x => x.title), ['样例'])
  offline = false
  await list.loadFavorites()
  assert.equal(list.data.unavailable, false)
  assert.deepEqual(list.data.items.map(x => x.title), [file.name, '样例'])
})

test('个人中心聚合资料数量、片段和收藏，模型尚未配置也可导航', async () => {
  const sandbox = environment(undefined, [file, other], false)
  marks.addEvidence(quote)
  marks.addFavorite({ materialId: 'example', page: 1, title: '样例' })
  const profile = page('profile')
  await profile.onShow()
  assert.equal(profile.data.count, 2)
  assert.equal(profile.data.chunks, 195)
  assert.equal(profile.data.bookmarks, 2)
  assert.equal(profile.data.configured, false)
  profile.visit(tap({ page: 'favorites' }))
  assert.equal(sandbox.routes.at(-1), '/pages/favorites/index')
})

test('个人中心局部失败仍显示资料，迟到的旧列表不会覆盖新数字', async () => {
  let held
  setupWx(req => {
    if (req.url.endsWith('/session')) success(req, { token: 'test' })
    else if (req.url.endsWith('/settings')) req.fail()
    else if (!held) held = req
    else success(req, { documents: [file] })
  })
  const profile = page('profile')
  const old = profile.onShow()
  await new Promise(setImmediate)
  await profile.onShow()
  success(held, { documents: [] })
  await old
  assert.equal(profile.data.chunks, 189)
  assert.equal(profile.data.configured, null)
  assert.match(profile.data.error, /连接服务失败/)
})

test('在收藏与原文、索引与片段之间重复切换复用已有页面', t => {
  const sandbox = setupWx(() => assert.fail())
  const old = global.getCurrentPages
  t.after(() => { global.getCurrentPages = old })
  const evidence = page('evidence')
  evidence.documentId = file.id
  evidence.chunkId = 'n65'
  const stack = [
    { route: 'pages/ask/index' }, { route: 'pages/favorites/index' },
    { route: 'pages/document/index', documentId: file.id }, evidence,
  ]
  global.getCurrentPages = () => stack
  wx.navigateBack = ({ delta }) => { stack.splice(-delta) }
  evidence.openDocument()
  assert.equal(stack.length, 3)
  openSection('favorites')
  assert.equal(stack.length, 2)
  evidence.openDocument()
  assert.equal(sandbox.routes[0], '/pages/document/index?id=d1&chunk=n65')
})

test('设置页阻止空密钥、非法模型名和非 HTTPS 端点，离页后不复用旧密钥草稿', async () => {
  const provider = { id: 'custom', label: '自定义', default_model: 'demo', base_url: '' }
  const sandbox = setupWx(req => {
    if (req.url.endsWith('/session')) success(req, { token: 'test' })
    else if (req.url.endsWith('/providers')) success(req, { providers: [provider] })
    else success(req, { provider: 'custom', model: 'demo', has_api_key: false })
  })
  const settings = page('settings')
  await settings.onLoad()
  settings.onEndpointInput(input('http://example.com'))
  await settings.onSave()
  assert.match(settings.data.error, /HTTPS/)
  settings.onEndpointInput(input('https://example.com/v1'))
  await settings.onSave()
  assert.match(settings.data.error, /首次配置/)
  settings.onModelInput(input('bad name'))
  await settings.onSave()
  assert.match(settings.data.error, /模型名称/)
  settings.onModelInput(input('demo'))
  settings.onKeyInput(input('first-draft'))
  settings.onEndpointInput(input('https://example.org/v1'))
  assert.equal(settings.apiKeyDraft, '')
  settings.onKeyInput(input('temporary'))
  settings.onHide()
  settings.onShow()
  await settings.onSave()
  assert.match(settings.data.error, /重新输入/)
  assert.equal(settings.apiKeyDraft, '')
  assert.equal(sandbox.requests.filter(req => req.method === 'PUT').length, 0)
})

test('点样例词直接检索，输入变更清理旧结果，超长文本不发请求', async () => {
  const sandbox = setupWx(req => success(req, { query: req.data.query, results: [
    { title: '接口', materialId: 'api', page: 1, excerpt: 'FastAPI 接口' },
  ] }))
  const search = page('search')
  await search.tryExample(tap({ query: 'FastAPI' }))
  assert.equal(search.data.results[0].snippet.match, 'FastAPI')
  search.onQueryInput(input('新'))
  assert.deepEqual(search.data.results, [])
  assert.equal(search.data.hasSearched, false)
  search.onQueryInput(input('中'.repeat(121)))
  await search.onSearch()
  assert.match(search.data.error, /120/)
  assert.equal(sandbox.requests.length, 1)
  search.clearQuery()
  assert.equal(search.data.query, '')
})

test('纯拒绝批次和重复点击不上传也不额外刷新，旧列表保持可查', async () => {
  const sandbox = environment(() => assert.fail())
  let select
  let count = 0
  wx.chooseMessageFile = opts => { count++; select = opts }
  wx.uploadFile = () => assert.fail()
  const library = page('library')
  await library.onShow()
  const before = sandbox.requests.length
  const first = library.chooseFiles()
  await library.chooseFiles()
  assert.equal(count, 1)
  select.success({ tempFiles: [{ name: 'pdf', size: 10 }, { name: 'empty.pdf', size: 0 }, { size: 1 }] })
  await first
  assert.equal(sandbox.requests.length, before)
  assert.ok(library.data.uploads.every(item => item.failed))
  assert.equal(library.data.visibleDocuments.length, 2)
  library.dismissUploads()
  assert.equal(library.data.uploads.length, 0)
})
