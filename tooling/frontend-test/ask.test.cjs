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
