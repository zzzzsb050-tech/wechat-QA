const { getCitation } = require('../../utils/workspace')

Page({
  data: { evidence: null, number: '', error: '', loading: false },

  onLoad(options) {
    this.documentId = options.id
    this.chunkId = options.chunk
    this.setData({ number: /^[1-9]\d*$/.test(options.number || '') ? options.number : '' })
    return this.loadEvidence()
  },

  async loadEvidence() {
    if (this.data.loading) return
    if (!this.documentId || !this.chunkId) {
      this.setData({ error: '缺少资料或出处位置。' })
      return
    }
    this.setData({ loading: true, error: '' })
    try {
      this.setData({ evidence: await getCitation(this.documentId, this.chunkId) })
    } catch (error) {
      this.setData({ error: error.message })
    } finally {
      this.setData({ loading: false })
    }
  },

  openDocument() {
    wx.navigateTo({ url: `/pages/document/index?id=${encodeURIComponent(this.documentId)}` })
  },
})
