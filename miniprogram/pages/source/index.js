const { getMaterial, getSource } = require('../../utils/api')
const { sourceKey, findFavorite, addFavorite, toggleBookmark } = require('../../utils/favorites')

const { openSection } = require('../../utils/chat')

Page({
  data: {
    material: null, source: null, loading: false, error: '',
    favorited: false, favoriteError: '',
  },

  onLoad(options) {
    this.materialId = options.id
    this.requestedPage = Number(options.page || 1)
    return this.loadPage(this.requestedPage)
  },

  onShow() {
    if (this.data.source) this.refreshFavorite(this.data.source)
  },

  async loadPage(page) {
    if (this.data.loading) return
    if (!this.materialId || !Number.isSafeInteger(page) || page < 1) {
      this.setData({ error: '地址中的资料编号或页码无效。' })
      return
    }
    this.requestedPage = page
    this.setData({ loading: true, error: '' })
    try {
      const material = this.data.material || await getMaterial(this.materialId)
      if (page > material.pageCount) throw new Error('页码超出资料范围。')
      const source = await getSource(this.materialId, page)
      const turning = !!this.data.source
      this.setData({ material, source })
      if (turning && typeof wx.pageScrollTo === 'function') wx.pageScrollTo({ scrollTop: 0, duration: 130 })
      this.refreshFavorite(source)
    } catch (error) {
      this.setData({ error: error.message })
    } finally {
      this.setData({ loading: false })
    }
  },

  retryPage() {
    return this.loadPage(this.requestedPage)
  },

  changePage(event) {
    if (!this.data.source) return
    const delta = Number(event.currentTarget.dataset.delta)
    return this.loadPage(this.data.source.page + delta)
  },

  refreshFavorite(source) {
    try {
      const key = sourceKey(source.materialId, source.page)
      const favorited = !!findFavorite(key)
      this.setData({ favorited, favoriteError: '' })
    } catch (_) {
      this.setData({ favorited: false, favoriteError: '暂时无法读取收藏。' })
    }
  },

  openFavorites() { openSection('favorites') },

  toggleFavorite() {
    const { source, loading } = this.data
    if (!source || loading) return
    toggleBookmark(this, sourceKey(source.materialId, source.page), () => addFavorite(source))
  },
})
