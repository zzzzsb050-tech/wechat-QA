const assert = require('node:assert/strict')
const { test } = require('node:test')
const { setupWx, page, tap, success } = require('./helpers.cjs')
const { uploadDocument } = require('../../miniprogram/utils/workspace')

const MiB = 1024 * 1024
const document = { id: 'slides', name: '窗口管理.pptx', format: 'pptx', size_bytes: 20 * MiB, chunk_count: 3 }
const chunk = { id: 'slide-2', locator: '第 2 张', text: '检查进程事件循环。' }

test('批量上传保留 20 MiB 课件原名与授权，过大文件不会发送', async () => {
  let documents = []
  let uploads = 0
  const sandbox = setupWx(request => {
    if (request.url.endsWith('/api/session')) success(request, { token: 'workspace-1' })
    else success(request, { documents })
  })
  wx.chooseMessageFile = options => {
    assert.equal(options.type, 'file')
    assert(options.extension.includes('pptx') && options.extension.includes('csv'))
    options.success({ tempFiles: [
      { name: document.name, path: 'wxfile://lecture.pptx', size: document.size_bytes },
      { name: 'too-large.pdf', path: 'wxfile://oversize.pdf', size: 51 * MiB },
    ] })
  }
  wx.uploadFile = options => {
    uploads++
    assert.equal(options.url, 'http://test.school/api/documents')
    assert.equal(options.name, 'file')
    assert.equal(options.filePath, 'wxfile://lecture.pptx')
    assert.equal(options.header.Authorization, 'Bearer workspace-1')
    assert.equal(options.formData.filename, document.name)
    return { onProgressUpdate(callback) {
      callback({ progress: 53 })
      documents = [document]
      options.success({ statusCode: 201, data: JSON.stringify(document) })
    } }
  }
  const library = page('library')
  await library.onShow()
  await library.chooseFiles()
  assert.equal(uploads, 1)
  assert.equal(library.data.uploads[0].status, '已导入')
  assert.equal(library.data.uploads[0].percent, 100)
  assert.equal(library.data.uploads[1].status, '超过 50 MB 限制')
  assert.equal(library.data.documents[0].id, 'slides')
  library.openDocument(tap({ id: 'slides' }))
  assert.equal(sandbox.routes.at(-1), '/pages/document/index?id=slides')
})

test('首次列表尚未返回时导入成功，较晚返回的旧列表不覆盖新资料', async () => {
  let oldList
  setupWx(request => {
    if (request.url.endsWith('/api/session')) success(request, { token: 'workspace-1' })
    else if (!oldList) oldList = request
    else success(request, { documents: [document] })
  })
  wx.chooseMessageFile = options => options.success({
    tempFiles: [{ name: document.name, path: 'wxfile://lecture.pptx', size: document.size_bytes }],
  })
  wx.uploadFile = options => options.success({ statusCode: 201, data: JSON.stringify(document) })
  const library = page('library')
  const oldLoad = library.onShow()
  await new Promise(setImmediate)
  assert(oldList)
  await library.chooseFiles()
  success(oldList, { documents: [] })
  await oldLoad
  assert.equal(library.data.uploads[0].status, '已导入')
  assert.deepEqual(library.data.documents.map(item => item.id), [document.id])
  assert.equal(library.data.loading, false)
})

test('私人资料详情保留原文位置，删除操作请求当前文件后返回列表', async () => {
  const sandbox = setupWx(request => {
    if (request.url.endsWith('/api/session')) success(request, { token: 'workspace-1' })
    else if (request.method === 'DELETE') success(request, { ok: true })
    else success(request, { ...document, chunks: [chunk] })
  })
  let didGoBack = false
  wx.navigateBack = () => { didGoBack = true }
  const detail = page('document')
  await detail.onLoad({ id: 'slides' })
  assert.equal(detail.data.chunks[0].locator, '第 2 张')
  detail.openExcerpt(tap({ id: 'slide-2' }))
  assert.equal(sandbox.routes.at(-1), '/pages/evidence/index?id=slides&chunk=slide-2')
  detail.confirmDelete()
  await detail.removeDocument()
  assert.equal(sandbox.requests.at(-1).method, 'DELETE')
  assert(sandbox.requests.at(-1).url.endsWith('/documents/slides'))
  assert(didGoBack)
})

test('从引用页删除资料后跳过同一资料的详情与引用页', async t => {
  const sandbox = setupWx(request => {
    if (request.url.endsWith('/api/session')) success(request, { token: 'workspace-1' })
    else success(request, { ok: true })
  })
  const detail = page('document')
  detail.documentId = 'slides'
  detail.setData({ record: document })
  detail.confirmDelete()
  const stack = [
    { route: 'pages/library/index' },
    { route: 'pages/document/index', documentId: 'slides' },
    { route: 'pages/evidence/index', documentId: 'slides' },
    detail,
  ]
  const previousGetCurrentPages = global.getCurrentPages
  global.getCurrentPages = () => stack
  t.after(() => { global.getCurrentPages = previousGetCurrentPages })
  wx.navigateBack = ({ delta }) => { stack.splice(-delta) }
  await detail.removeDocument()
  assert.equal(sandbox.requests.at(-1).method, 'DELETE')
  assert.equal(stack.at(-1).route, 'pages/library/index')
})

test('导入失败优先展示服务端字符串，异常响应使用通用提示', async () => {
  setupWx(request => success(request, { token: 'workspace-1' }))
  const file = { name: 'scan.pdf', path: 'wxfile://scan.pdf' }
  wx.uploadFile = options => options.success({ statusCode: 422, data: '{"detail":"请先对 PDF 进行 OCR。"}' })
  await assert.rejects(() => uploadDocument(file), /先对 PDF 进行 OCR/)
  wx.uploadFile = options => options.success({ statusCode: 413, data: '<html>Payload too large</html>' })
  await assert.rejects(() => uploadDocument(file), /超过服务器的导入大小限制/)
})
