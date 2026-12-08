const assert = require('node:assert/strict')
const { test } = require('node:test')
const { setupWx, page, input, tap, success } = require('./helpers.cjs')

const document = { id: 'class-notes', name: '讲义.txt', format: 'txt', chunk_count: 2, size_bytes: 100 }
const first = { id: 'a', document_id: document.id, document_name: document.name, locator: '第 1 段', text: '第一页。' }
const second = { id: 'b', document_id: document.id, document_name: document.name, locator: '第 2 段', text: '第二页。\n这一行也是原文。' }

function sampleResponses(request, reply) {
  if (request.url.endsWith('/api/session')) success(request, { token: 'workspace-1' })
  else if (request.url.endsWith('/api/documents')) success(request, { documents: [document] })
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
  assert.equal(ask.data.status, 'answered')
  assert.deepEqual(ask.data.answerParts.filter(part => part.number).map(part => part.number), [1, 2])
  ask.openCitation(tap({ number: 2 }))
  assert.equal(sandbox.routes.at(-1), '/pages/evidence/index?id=class-notes&chunk=b&number=2')
  const evidence = page('evidence')
  await evidence.onLoad({ id: document.id, chunk: 'b', number: '2' })
  assert.equal(evidence.data.evidence.text, second.text)
  assert.equal(evidence.data.evidence.locator, second.locator)
})

test('缺少出处或服务失败时不显示无出处回答，重试可完成', async () => {
  let fail = true
  const sandbox = setupWx(request => {
    if (fail && request.url.endsWith('/api/ask')) request.fail()
    else sampleResponses(request, { status: 'uncited', answer: '这段不能显示', citations: [first] })
  })
  const ask = page('ask')
  ask.onLoad({})
  await ask.onShow()
  ask.onQuestionInput(input('细节是什么'))
  await ask.onAsk()
  assert.equal(ask.data.requestFailed, true)
  assert.equal(ask.data.loading, false)
  fail = false
  await ask.retry()
  assert.equal(ask.data.status, 'uncited')
  assert.deepEqual(ask.data.answerParts, [])
  assert.deepEqual(sandbox.requests.at(-1).data, { question: '细节是什么' })
})
