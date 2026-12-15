const { getCitation } = require('../../utils/workspace')
const { rememberPosition } = require('../../utils/documents')
const { evidenceKey, findFavorite, addEvidence, toggleBookmark } = require('../../utils/favorites')
const { openSection, openChat } = require('../../utils/chat')

Page({
  data: { evidence: null, number: '', error: '', loading: false, favorited: false, favoriteError: '' },

  onLoad(options) {
    this.documentId = options.id
    this.chunkId = options.chunk
    this.setData({ number: /^[1-9]\d*$/.test(options.number || '') ? options.number : '' })
    return this.loadEvidence()
  },

  onShow() {
    if (this.data.evidence) this.refreshFavorite()
  },

  refreshFavorite() {
    try {
      this.setData({ favorited: !!findFavorite(evidenceKey(this.documentId, this.chunkId)), favoriteError: '' })
    } catch (_) {
      this.setData({ favoriteError: '暂时无法读取收藏。' })
    }
  },

  toggleFavorite() {
    const evidence = this.data.evidence
    if (evidence) toggleBookmark(this, evidenceKey(this.documentId, this.chunkId), () => addEvidence(evidence))
  },

  openFavorites() { openSection('favorites') },
  askDocument() { openChat(this.documentId) },

  async loadEvidence() {
    if (this.data.loading) return
    if (!this.documentId || !this.chunkId) {
      this.setData({ error: '缺少资料或出处位置。' })
      return
    }
    this.setData({ loading: true, error: '' })
    try {
      const evidence = await getCitation(this.documentId, this.chunkId)
      const showPageHint = /^第\s*\d+\s*(页|张幻灯片)/.test(evidence.locator)
      this.setData({ evidence, showPageHint })
      if (!this.closed) rememberPosition(evidence)
      this.refreshFavorite()
    } catch (error) {
      this.setData({ error: error.message })
    } finally {
      this.setData({ loading: false })
    }
  },

  onUnload() { this.closed = true },

  openDocument() {
    const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : []
    const index = pages.findIndex(p => p.route === 'pages/document/index' && p.documentId === this.documentId)
    if (index >= 0) {
      wx.navigateBack({ delta: pages.length - index - 1 })
      return
    }
    const query = 'id=' + encodeURIComponent(this.documentId) + '&chunk=' + encodeURIComponent(this.chunkId)
    wx.navigateTo({ url: '/pages/document/index?' + query })
  },
})
