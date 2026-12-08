const { listFavorites, updateNote, removeFavorite } = require('../../utils/favorites')

Page({
  data: { items: [], editingKey: '', note: '', error: '' },

  onShow() {
    this.loadFavorites()
  },

  loadFavorites() {
    try {
      this.setData({ items: listFavorites(), error: '' })
    } catch (_) {
      this.setData({ error: '暂时无法读取收藏，请重试。' })
    }
  },

  openSource(event) {
    const { id, page } = event.currentTarget.dataset
    wx.navigateTo({ url: `/pages/source/index?id=${encodeURIComponent(id)}&page=${page}` })
  },

  editFavorite(event) {
    const key = event.currentTarget.dataset.key
    const item = this.data.items.find(entry => entry.key === key)
    if (item) this.setData({ editingKey: item.key, note: item.note, error: '' })
  },

  onNoteInput(event) {
    this.setData({ note: event.detail.value, error: '' })
  },

  cancelEdit() {
    this.setData({ editingKey: '', note: '', error: '' })
  },

  saveNote() {
    if (!this.data.editingKey) return
    const { editingKey, note } = this.data
    if (note.length > 160) {
      this.setData({ error: '备注请控制在 160 字内。' })
      return
    }
    try {
      updateNote(editingKey, note)
      this.setData({ editingKey: '', note: '' })
      this.loadFavorites()
      wx.showToast({ title: '备注已保存', icon: 'none' })
    } catch (_) {
      this.setData({ error: '备注保存失败，请重试。' })
    }
  },

  deleteFavorite(event) {
    const key = event.currentTarget.dataset.key
    try {
      removeFavorite(key)
      if (this.data.editingKey === key) this.cancelEdit()
      this.loadFavorites()
      wx.showToast({ title: '已删除收藏', icon: 'none' })
    } catch (_) {
      this.setData({ error: '删除失败，请重试。' })
    }
  },
})
