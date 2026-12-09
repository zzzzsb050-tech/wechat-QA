const { getDocument, deleteDocument } = require('../../utils/workspace')
const { displayDocument, evidencePath } = require('../../utils/documents')
const { openChat } = require('../../utils/chat')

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
    openChat(this.documentId)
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
      this.setData({ record: null, chunks: [] })
      const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : []
      let destination = pages.length - 1
      while (destination >= 0 && pages[destination].documentId === this.documentId) destination--
      const openLibrary = () => wx.reLaunch({ url: '/pages/library/index' })
      if (pages.length && destination < 0) {
        openLibrary()
      } else {
        const delta = pages.length ? pages.length - 1 - destination : 1
        if (delta > 0) wx.navigateBack({ delta, fail: openLibrary })
      }
    } catch (error) {
      this.setData({ error: error.message })
    } finally {
      this.setData({ deleting: false })
    }
  },
})
