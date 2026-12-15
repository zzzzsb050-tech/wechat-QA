const storageKey = 'course-material-finder:favorites:v1'
const privateKey = 'wechat-qa:excerpt-favorites:v1'

function sourceKey(materialId, page) {
  return `${materialId}:${page}`
}

function evidenceKey(documentId, chunkId) {
  return `excerpt:${documentId}:${chunkId}`
}

function read(key) {
  const items = wx.getStorageSync(key)
  if (items === '' || items === undefined || items === null) return []
  if (!Array.isArray(items) || items.some(item => typeof item?.key !== 'string' || typeof item.note !== 'string')) {
    throw new Error('收藏数据格式异常。')
  }
  return items
}

// Keep the old sample format. Only display a private mark after the server
// has returned its document in this workspace. Do not cache course text or keys.
function listFavorites(documents = []) {
  const titles = new Map(documents.map(item => [item.id, item.name]))
  const visible = documents.length ? read(privateKey)
    .filter(item => titles.has(item.documentId))
    .map(item => ({ ...item, title: titles.get(item.documentId) })) : []
  return [...visible, ...read(storageKey)]
}

function hasPrivateFavorites() {
  return read(privateKey).length > 0
}

function storeFor(key) {
  return key.startsWith('excerpt:') ? privateKey : storageKey
}

function findFavorite(key) {
  return read(storeFor(key)).find(item => item.key === key)
}

function insert(item) {
  const key = storeFor(item.key)
  const items = read(key)
  if (items.some(entry => entry.key === item.key)) return
  const saved = item.documentId
    ? { key: item.key, documentId: item.documentId, chunkId: item.chunkId, locator: item.locator, note: item.note }
    : item
  wx.setStorageSync(key, [saved, ...items])
}

function addFavorite(source) {
  const { materialId, page, title } = source
  insert({ key: sourceKey(materialId, page), materialId, page, title, note: '' })
}

function addEvidence(evidence) {
  const { document_id: documentId, id: chunkId, locator } = evidence
  insert({ key: evidenceKey(documentId, chunkId), documentId, chunkId, locator, note: '' })
}

function updateNote(key, note) {
  const bucket = storeFor(key)
  const items = read(bucket)
  if (!items.some(item => item.key === key)) throw new Error('找不到这条收藏。')
  wx.setStorageSync(bucket, items.map(item => item.key === key
    ? { ...item, note: note.trim() }
    : item))
}

function removeFavorite(key) {
  const bucket = storeFor(key)
  wx.setStorageSync(bucket, read(bucket).filter(item => item.key !== key))
}

function forgetDocument(documentId) {
  const items = read(privateKey)
  const kept = items.filter(item => item.documentId !== documentId)
  if (kept.length !== items.length) wx.setStorageSync(privateKey, kept)
}

// Reading and writing are separate so a failed write never looks like success.
function toggleBookmark(page, key, save) {
  const apply = () => {
    try {
      const removing = !!findFavorite(key)
      if (removing) removeFavorite(key)
      else save()
      page.setData({ favorited: !removing, favoriteError: '' })
      wx.showToast({ title: removing ? '已取消收藏' : '已收藏', icon: 'none' })
    } catch (_) {
      page.setData({ favoriteError: '收藏保存失败，请重试。' })
    }
  }
  try {
    if (findFavorite(key)?.note) {
      wx.showModal({
        title: '取消收藏？', content: '这条收藏的备注也会被删除。', confirmText: '取消收藏',
        confirmColor: '#b12940', success: ({ confirm }) => { if (confirm) apply() },
      })
    } else apply()
  } catch (_) {
    page.setData({ favoriteError: '暂时无法读取收藏。' })
  }
}

module.exports = {
  sourceKey, evidenceKey, listFavorites, hasPrivateFavorites, findFavorite,
  addFavorite, addEvidence, updateNote, removeFavorite, restoreFavorite: insert, forgetDocument, toggleBookmark,
}
