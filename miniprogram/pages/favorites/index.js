const { listFavorites, hasPrivateFavorites, updateNote, removeFavorite, restoreFavorite } = require('../../utils/favorites')
const { listDocuments } = require('../../utils/workspace')
const { evidencePath, filterKey } = require('../../utils/documents')
const { openSection } = require('../../utils/chat')

Page({
  data: {
    items: [], visible: [], filter: '', editingKey: '', note: '', error: '',
    removed: null, loading: false, unavailable: false,
  },

  onShow() { return this.loadFavorites() },

  async loadFavorites() {
    const current = {}
    this.request = current
    this.documents = []
    this.setData({ unavailable: false, error: '', loading: false, removed: null })
    try {
      this.refresh()
      if (!hasPrivateFavorites()) return
      this.setData({ loading: true })
      const { documents } = await listDocuments()
      if (this.request !== current) return
      this.documents = documents
      this.refresh()
    } catch (_) {
      if (this.request !== current) return
      if (this.data.loading) this.setData({ unavailable: true })
      else this.setData({ items: [], visible: [], error: '暂时无法读取收藏，请重试。' })
    } finally {
      if (this.request === current) this.setData({ loading: false })
    }
  },

  refresh(filter = this.data.filter) {
    const items = listFavorites(this.documents || [])
    const query = filterKey(filter)
    const visible = items.filter(item => [item.title, item.note, item.locator || '第 ' + item.page + ' 页']
      .some(value => filterKey(value).includes(query)))
    const editing = this.data.editingKey && items.some(item => item.key === this.data.editingKey)
    this.setData({ items, visible, filter, error: '', ...(editing ? {} : { editingKey: '', note: '' }) })
  },

  onFilter(event) {
    try { this.refresh(event.detail.value) } catch (_) { this.setData({ error: '暂时无法读取收藏。' }) }
  },
  clearFilter() { this.onFilter({ detail: { value: '' } }) },
  openCatalog() { openSection('catalog') },

  openSource(event) {
    const { id, page, key } = event.currentTarget.dataset
    const item = this.data.items.find(entry => entry.key === key)
    const url = item?.documentId ? evidencePath(item.documentId, item.chunkId)
      : `/pages/source/index?id=${encodeURIComponent(id)}&page=${page}`
    wx.navigateTo({ url })
  },

  editFavorite(event) {
    const key = event.currentTarget.dataset.key
    const item = this.data.items.find(entry => entry.key === key)
    if (item) this.setData({ editingKey: item.key, note: item.note, error: '' })
  },

  onNoteInput(event) { this.setData({ note: event.detail.value, error: '' }) },
  cancelEdit() { this.setData({ editingKey: '', note: '', error: '' }) },

  saveNote() {
    const { editingKey, note } = this.data
    if (!editingKey) return
    if (note.length > 160) {
      this.setData({ error: '备注请控制在 160 字内。' })
      return
    }
    try {
      updateNote(editingKey, note)
      this.cancelEdit()
      this.refresh()
      wx.showToast({ title: '备注已保存', icon: 'none' })
    } catch (_) {
      this.setData({ error: '备注保存失败，请重试。' })
    }
  },

  deleteFavorite(event) {
    const key = event.currentTarget.dataset.key
    const item = this.data.items.find(entry => entry.key === key)
    if (!item) return
    try {
      removeFavorite(key)
      if (this.data.editingKey === key) this.cancelEdit()
      this.setData({ removed: item })
      this.refresh()
    } catch (_) {
      this.setData({ error: '删除失败，请重试。' })
    }
  },

  undoRemove() {
    if (!this.data.removed) return
    try {
      restoreFavorite(this.data.removed)
      this.setData({ removed: null })
      this.refresh()
    } catch (_) {
      this.setData({ error: '恢复收藏失败，请稍后重试。' })
    }
  },
})
