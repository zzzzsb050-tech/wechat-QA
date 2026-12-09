const assert = require('node:assert/strict')
const { test } = require('node:test')
const { setupWx, page, input, tap, success } = require('./helpers.cjs')

const document = { id: 'class-notes', name: '讲义.txt', format: 'txt', chunk_count: 2, size_bytes: 100 }
const otherDocument = { id: 'paper', name: '论文.txt', format: 'txt', chunk_count: 1, size_bytes: 50 }
const first = { id: 'a', document_id: document.id, document_name: document.name, locator: '第 1 段', text: '第一页。' }
const second = { id: 'b', document_id: document.id, document_name: document.name, locator: '第 2 段', text: '第二页。\n这一行也是原文。' }

function sampleResponses(request, reply) {
  if (request.url.endsWith('/api/session')) success(request, { token: 'workspace-1' })
  else if (request.url.endsWith('/api/documents')) success(request, { documents: [document, otherDocument] })
  else if (request.url.endsWith('/api/settings')) success(request, { has_api_key: true })
  else if (request.url.endsWith('/chunks/b')) success(request, second)
  else success(request, reply)
}

test('问答限定所选资料，正文 [2] 点开具体第二段原文', async () => {
  const sandbox = setupWx(request => sampleResponses(request, {
    status: 'answered', answer: '结论见 [1]，细节见 [2]。', citations: [first, second],
  }))
  const ask = page('ask')
  ask.onLoad({ id: document.id })
  await ask.onShow()
  ask.onQuestionInput(input('请整理结论'))
  await ask.onAsk()
  const request = sandbox.requests.at(-1)
  assert.deepEqual(request.data, { question: '请整理结论', document_ids: [document.id] })
  assert.equal(request.timeout, 60000)
  const turn = ask.data.turns[0]
  assert.equal(turn.status, 'answered')
  assert.deepEqual(turn.answerParts.filter(part => part.number).map(part => part.number), [1, 2])
  assert.equal(ask.data.question, '')
  assert.equal(ask.data.latestAnchor, 'chat-end-2')
  assert.equal(ask.data.scrollTarget, ask.data.latestAnchor)
  ask.openCitation(tap({ turn: turn.id, number: 2 }))
  assert.equal(sandbox.routes.at(-1), '/pages/evidence/index?id=class-notes&chunk=b&number=2')
  const evidence = page('evidence')
  await evidence.onLoad({ id: document.id, chunk: 'b', number: '2' })
  assert.equal(evidence.data.evidence.text, second.text)
  assert.equal(evidence.data.evidence.locator, second.locator)
})

test('故障后按原题和原范围重试，未引用的文本不显示也不改新草稿', async () => {
  let fail = true
  const sandbox = setupWx(request => {
    if (fail && request.url.endsWith('/api/ask')) request.fail()
    else sampleResponses(request, { status: 'uncited', answer: '这段不能显示', citations: [first] })
  })
  const ask = page('ask')
  ask.onLoad({ id: document.id })
  await ask.onShow()
  ask.onQuestionInput(input('细节是什么'))
  await ask.onAsk()
  const id = ask.data.turns[0].id
  assert.equal(ask.data.turns[0].status, 'error')
  assert.equal(ask.data.pendingTurnId, 0)
  ask.onScopeChange(input(2))
  ask.onQuestionInput(input('这是另一条草稿'))
  fail = false
  await ask.retryTurn(tap({ turn: id }))
  assert.equal(ask.data.turns[0].status, 'uncited')
  assert.deepEqual(ask.data.turns[0].answerParts, [])
  assert.equal(ask.data.turns.length, 1)
  assert.equal(ask.data.question, '这是另一条草稿')
  assert.equal(ask.data.scopeId, otherDocument.id)
  assert.deepEqual(sandbox.requests.at(-1).data, { question: '细节是什么', document_ids: [document.id] })
})

test('接连提问和搜原文均保留旧记录，各条编号按自己的出处解析', async () => {
  const other = { id: 'c', document_id: otherDocument.id, document_name: otherDocument.name, locator: '第 1 段', text: '论文的下一段。' }
  const sandbox = setupWx(request => {
    if (request.url.endsWith('/documents/search')) success(request, { results: [other] })
    else sampleResponses(request, { status: 'answered', answer: '详见资料 [1]。', citations: [first] })
  })
  const ask = page('ask')
  ask.onLoad({})
  await ask.onShow()
  ask.onQuestionInput(input('先问讲义'))
  await ask.onAsk()
  const oldAnchor = ask.data.scrollTarget
  ask.onQuestionInput(input('再查论文'))
  ask.onScopeChange(input(2))
  await ask.onSearch()
  assert.deepEqual(ask.data.turns.map(turn => [turn.question, turn.status]), [
    ['先问讲义', 'answered'], ['再查论文', 'found'],
  ])
  assert.notEqual(ask.data.scrollTarget, oldAnchor)
  assert.deepEqual(sandbox.requests.at(-1).data, { query: '再查论文', document_ids: [otherDocument.id] })
  ask.openCitation(tap({ turn: 1, number: 1 }))
  ask.openCitation(tap({ turn: 2, number: 1 }))
  assert.deepEqual(sandbox.routes, [
    '/pages/evidence/index?id=class-notes&chunk=a&number=1', '/pages/evidence/index?id=paper&chunk=c&number=1',
  ])
})

test('结构化回答只给后端明确标注的编号添加出处链接', async () => {
  const sandbox = setupWx(request => sampleResponses(request, {
    status: 'answered',
    answer: '原文写成 [1]，结论见 [1]。',
    answer_parts: [{ text: '原文写成 [1]，结论见 ' }, { text: '[1]', number: 1 }, { text: '。' }],
    citations: [first],
  }))
  const ask = page('ask')
  ask.onLoad()
  await ask.onShow()
  ask.onQuestionInput(input('请说明例子'))
  await ask.onAsk()
  const [turn] = ask.data.turns
  assert.deepEqual(turn.answerParts.map(part => [part.value, part.number]), [
    ['原文写成 [1]，结论见 ', 0], ['[1]', 1], ['。', 0],
  ])
  ask.openCitation(tap({ turn: turn.id, number: 1 }))
  assert.equal(sandbox.routes.at(-1), '/pages/evidence/index?id=class-notes&chunk=a&number=1')
})

test('重新显示首页时比旧的在途请求更新范围与模型配置', async () => {
  let oldSettings
  setupWx(request => {
    if (request.url.endsWith('/api/settings') && !oldSettings) oldSettings = request
    else sampleResponses(request)
  })
  const ask = page('ask')
  ask.onLoad()
  const oldLoad = ask.onShow()
  await new Promise(setImmediate)
  assert(oldSettings)
  await ask.onShow()
  success(oldSettings, { has_api_key: false })
  await oldLoad
  assert.equal(ask.data.ready, true)
  assert.equal(ask.data.hasKey, true)
  assert.equal(ask.data.setupLoading, false)
})

test('原文检索在模型设置等待或读取失败时仍可使用', async () => {
  let pendingSettings
  const sandbox = setupWx(request => {
    if (request.url.endsWith('/api/settings')) pendingSettings = request
    else sampleResponses(request, { results: [first] })
  })
  const ask = page('ask')
  ask.onLoad({ id: document.id })
  const load = ask.onShow()
  await new Promise(setImmediate)
  assert(pendingSettings)
  assert.equal(ask.data.ready, true)
  assert.equal(ask.data.setupLoading, true)
  assert.equal(ask.data.modelReady, false)
  ask.onQuestionInput(input('第一页'))
  await ask.onSearch()
  assert.equal(ask.data.turns[0].status, 'found')
  assert.deepEqual(sandbox.requests.at(-1).data, { query: '第一页', document_ids: [document.id] })

  pendingSettings.fail()
  await load
  assert.match(ask.data.setupError, /读取模型设置/)
  assert.equal(ask.data.setupAuthError, false)
  ask.onQuestionInput(input('哪些是原文'))
  await ask.onAsk()
  assert.match(ask.data.composerError, /模型设置还没有读取成功/)
  assert.equal(ask.data.turns.length, 1)
  await ask.onSearch()
  assert.equal(ask.data.turns[1].status, 'found')
  assert.equal(sandbox.requests.filter(request => request.url.endsWith('/documents/search')).length, 2)
})

test('模型设置返回凭证错误后，较晚的资料列表不会重新开启检索', async () => {
  let pendingDocuments
  const sandbox = setupWx(request => {
    if (request.url.endsWith('/api/documents')) pendingDocuments = request
    else if (request.url.endsWith('/api/settings')) request.success({ statusCode: 401 })
    else sampleResponses(request)
  })
  const ask = page('ask')
  ask.onLoad()
  const load = ask.onShow()
  await new Promise(setImmediate)
  assert.equal(ask.data.setupAuthError, true)
  success(pendingDocuments, { documents: [document] })
  await load
  assert.equal(ask.data.ready, false)
  assert.equal(ask.data.modelReady, false)
  assert.match(ask.data.setupError, /凭证无效/)
  ask.onQuestionInput(input('第一页'))
  await ask.onSearch()
  assert.equal(sandbox.requests.filter(request => request.url.endsWith('/documents/search')).length, 0)
})

test('首页仅在用户明确选择后替换失效凭证，创建失败保留原凭证', async () => {
  const key = `wechat-qa:workspace:v2:${encodeURIComponent('http://test.school')}`
  const storage = new Map([[key, 'old-workspace']])
  let failCreation = true
  const sandbox = setupWx(request => {
    if (request.url.endsWith('/api/session')) {
      if (failCreation) request.fail()
      else success(request, { token: 'new-workspace' })
    } else if (request.header.Authorization === 'Bearer old-workspace') {
      request.success({ statusCode: 401 })
    } else if (request.url.endsWith('/api/documents')) {
      success(request, { documents: [] })
    } else {
      success(request, { has_api_key: false })
    }
  }, storage)
  const ask = page('ask')
  ask.onLoad()
  ask.archivedTurns.push({ id: 1, question: '更早的对话' })
  ask.setData({ turns: [{ id: 2, question: '旧对话' }], hasOlderTurns: true })
  await ask.onShow()
  assert.equal(ask.data.setupAuthError, true)
  let modal
  wx.showModal = options => { modal = options }
  ask.confirmResetWorkspace()
  modal.success({ confirm: false })
  assert.equal(sandbox.requests.filter(request => request.url.endsWith('/api/session')).length, 0)
  await ask.resetWorkspace()
  assert.equal(storage.get(key), 'old-workspace')
  assert.equal(ask.data.turns.length, 1)
  assert.equal(ask.archivedTurns.length, 1)

  failCreation = false
  await ask.resetWorkspace()
  assert.equal(storage.get(key), 'new-workspace')
  assert.equal(ask.data.setupAuthError, false)
  assert.equal(ask.data.ready, true)
  assert.deepEqual(ask.data.turns, [])
  assert.deepEqual(ask.archivedTurns, [])
  assert.equal(ask.data.hasOlderTurns, false)
})

test('长会话按载荷分页保留早期消息，重试与出处仍对应原回合', async () => {
  const answer = '课程例子用来说明定义和条件。'.repeat(350)
  const reply = { status: 'answered', answer: `${answer}[1]`, citations: [first] }
  let firstAttempt = true
  let pendingRetry
  const sandbox = setupWx(request => {
    if (request.url.endsWith('/api/ask') && request.data.question === '请说明第 1 个例子') {
      if (firstAttempt) request.fail()
      else pendingRetry = request
      firstAttempt = false
    } else sampleResponses(request, reply)
  })
  const ask = page('ask')
  ask.onLoad()
  await ask.onShow()
  const changes = []
  const setData = ask.setData
  ask.setData = function (data, callback) {
    changes.push({
      keys: Object.keys(data),
      bytes: Buffer.byteLength(JSON.stringify(data)),
      answered: Object.values(data).some(turn => turn?.status === 'answered'),
    })
    setData.call(this, data, callback)
  }
  for (let i = 1; i <= 40; i++) {
    ask.onQuestionInput(input(`请说明第 ${i} 个例子`))
    await ask.onAsk()
    assert(ask.data.turns.length <= 32)
    assert.equal(ask.data.pendingTurnId, 0)
  }
  const replies = changes.filter(change => change.answered)
  assert.equal(replies.length, 39)
  assert(replies.every(change => change.keys.some(key => /^turns\[\d+\]$/.test(key)) && !change.keys.includes('turns')))
  assert(changes.some(change => change.keys.includes('turns')))
  assert.equal(ask.data.hasOlderTurns, true)
  assert(ask.data.turns[0].id > 1)
  assert.equal(ask.data.turns.at(-1).id, 40)

  const earlierIds = []
  let pages = 0
  do {
    ask.showEarlierTurns()
    earlierIds.unshift(...ask.data.turns.map(turn => turn.id))
    pages++
  } while (ask.data.archiveStart > 0)
  assert(pages > 1)
  assert.equal(ask.data.turns[0].status, 'error')
  const retry = ask.retryTurn(tap({ turn: 1 }))
  await new Promise(setImmediate)
  ask.showLatestTurns()
  assert.equal(ask.data.archiveStart, 0)
  assert.equal(pendingRetry.data.question, '请说明第 1 个例子')
  success(pendingRetry, reply)
  await retry
  ask.openCitation(tap({ turn: 1, number: 1 }))
  assert.equal(sandbox.routes.at(-1), '/pages/evidence/index?id=class-notes&chunk=a&number=1')
  ask.showLatestTurns()
  assert.equal(ask.data.archiveStart, -1)
  assert.deepEqual([...earlierIds, ...ask.data.turns.map(turn => turn.id)], Array.from({ length: 40 }, (_, i) => i + 1))
  do {
    ask.showEarlierTurns()
  } while (ask.data.archiveStart > 0)
  assert.equal(ask.data.turns[0].status, 'answered')
  assert(changes.every(change => change.bytes <= 256 * 1024))
})

test('从资料页回到已有聊天页面时只变更输入范围，不新增聊天副本', t => {
  const sandbox = setupWx(() => assert.fail('已有页面的返回不需请求后端'))
  const { openChat } = require('../../miniprogram/utils/chat')
  const ask = page('ask')
  ask.onLoad({})
  ask.setData({ turns: [{ id: 1, question: '想保留的问题' }] })
  global.getCurrentPages = () => [
    Object.assign(ask, { route: 'pages/ask/index' }), { route: 'pages/library/index' }, { route: 'pages/document/index' },
  ]
  t.after(() => { delete global.getCurrentPages })
  let delta
  wx.navigateBack = options => { delta = options.delta }
  openChat(document.id)
  assert.equal(delta, 2)
  assert.equal(ask.data.scopeId, document.id)
  assert.equal(ask.data.turns[0].question, '想保留的问题')
  assert.deepEqual(sandbox.routes, [])
})
