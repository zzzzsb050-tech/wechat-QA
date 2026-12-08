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

module.exports = { displayDocument, evidencePath }
