function displayDocument(record) {
  const bytes = record.size_bytes
  const size = bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.ceil(bytes / 1024))} KB`
  return { ...record, kind: record.format.toUpperCase(), size }
}

function evidencePath(documentId, chunkId, number) {
  const base = `/pages/evidence/index?id=${encodeURIComponent(documentId)}&chunk=${encodeURIComponent(chunkId)}`
  return number ? `${base}&number=${number}` : base
}

function filterKey(value) {
  return value.normalize('NFKC').replace(/\s+/g, '').toLowerCase()
}

// Keep a single pointer, never the file name, question, answer, or page text.
const positionKey = 'wechat-qa:reading-position:v1'

function rememberPosition({ document_id: documentId, id: chunkId, locator }) {
  if (!documentId || !chunkId || !locator) return
  try {
    wx.setStorageSync(positionKey, { documentId, chunkId, locator })
  } catch (_) {
    // A full or unavailable local cache must not prevent reading the page.
  }
}

function readingPosition(documents, scopeId) {
  try {
    const position = wx.getStorageSync(positionKey)
    if (!position || !position.documentId || typeof position.chunkId !== 'string'
      || !position.chunkId || typeof position.locator !== 'string') return null
    if (scopeId && position.documentId !== scopeId) return null
    const record = documents.find(item => item.id === position.documentId)
    if (record) return {
      documentId: record.id, name: record.name, chunkId: position.chunkId, locator: position.locator,
    }
  } catch (_) {
    return null
  }
  return null
}

function clearPosition(documentId) {
  if (wx.getStorageSync(positionKey)?.documentId === documentId) wx.removeStorageSync(positionKey)
}

// Literal text nodes only. The same helper works for formulas and user-entered punctuation.
function excerpt(text, query, limit = 140) {
  const words = (query || '').trim().split(/\s+/).filter(Boolean)
  const lower = text.toLowerCase()
  let at = -1
  let length = 0
  for (const word of words) {
    at = lower.indexOf(word.toLowerCase())
    if (at >= 0) {
      length = Math.min(word.length, limit)
      break
    }
  }
  const start = Math.max(0, at - Math.min(20, limit - length))
  const end = start + limit
  const split = Math.max(start, at)
  return {
    before: (start ? '…' : '') + text.slice(start, split),
    match: text.slice(split, split + length),
    after: text.slice(split + length, end) + (text.length > end ? '…' : ''),
  }
}

module.exports = {
  displayDocument, evidencePath, excerpt, filterKey, readingPosition, rememberPosition, clearPosition,
}
