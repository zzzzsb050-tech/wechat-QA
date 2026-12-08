const { getDocument, deleteDocument } = require('../../utils/workspace')
const { displayDocument, evidencePath } = require('../../utils/documents')

Page({
  data: { record: null, chunks: [], loading: false, deleting: false, error: '' },

  onLoad(options) {
    this.documentId = options.id
    return this.loadDocument()
  },

  async loadDocument() {
    if (this.data.loading) return
    if (!this.documentId) {
      this.setData({ error: '未选择需查看的资料。' })
      return
    }
    this.setData({ loading: true, error: '' })
    try {
      const { chunks, ...record } = await getDocument(this.documentId)
      this.setData({ record: displayDocument(record), chunks: chunks.map(chunk => ({
        id: chunk.id, locator: chunk.locator, preview: chunk.text.slice(0, 160),
      })) })
    } catch (error) {
      this.setData({ error: error.message })
    } finally {
      this.setData({ loading: false })
    }
  },

  openExcerpt(event) {
    wx.navigateTo({ url: evidencePath(this.documentId, event.currentTarget.dataset.id) })
  },

  askDocument() {
    const { name } = this.data.record
    wx.navigateTo({ url: `/pages/ask/index?id=${encodeURIComponent(this.documentId)}&name=${encodeURIComponent(name)}` })
  },

  confirmDelete() {
    if (this.data.deleting) return
    wx.showModal({
      title: '删除资料', content: '移除这份原文及其索引？删除后需重新导入才能检索。',
      confirmText: '删除', confirmColor: '#9b3f2e',
      success: ({ confirm }) => { if (confirm) this.removeDocument() },
    })
  },

  async removeDocument() {
    if (this.data.deleting) return
    this.setData({ deleting: true, error: '' })
    try {
      await deleteDocument(this.documentId)
      wx.navigateBack({ delta: 1 })
    } catch (error) {
      this.setData({ error: error.message })
    } finally {
      this.setData({ deleting: false })
    }
  },
})
