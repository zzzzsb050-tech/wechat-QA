const storageKey = 'course-material-finder:favorites:v1'

function sourceKey(materialId, page) {
  return `${materialId}:${page}`
}

function listFavorites() {
  const items = wx.getStorageSync(storageKey)
  if (items === '' || items === undefined || items === null) return []
  if (!Array.isArray(items)) throw new Error('收藏数据格式异常。')
  return items
}

function addFavorite(source) {
  const key = sourceKey(source.materialId, source.page)
  const items = listFavorites()
  if (items.some(item => item.key === key)) return
  wx.setStorageSync(storageKey, [{
    key, materialId: source.materialId, page: source.page, title: source.title, note: '',
  }, ...items])
}

function updateNote(key, note) {
  const items = listFavorites()
  if (!items.some(item => item.key === key)) throw new Error('找不到这条收藏。')
  wx.setStorageSync(storageKey, items.map(item => item.key === key
    ? { ...item, note: note.trim() }
    : item))
}

function removeFavorite(key) {
  wx.setStorageSync(storageKey, listFavorites().filter(item => item.key !== key))
}

module.exports = { sourceKey, listFavorites, addFavorite, updateNote, removeFavorite }
