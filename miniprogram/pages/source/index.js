const { getMaterial, getSource } = require('../../utils/api')
const { sourceKey, listFavorites, addFavorite, removeFavorite } = require('../../utils/favorites')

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
      this.setData({ material, source })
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
      const favorited = listFavorites().some(item => item.key === key)
      this.setData({ favorited, favoriteError: '' })
    } catch (_) {
      this.setData({ favorited: false, favoriteError: '暂时无法读取收藏。' })
    }
  },

  toggleFavorite() {
    const { source, favorited } = this.data
    if (!source) return
    try {
      if (favorited) removeFavorite(sourceKey(source.materialId, source.page))
      else addFavorite(source)
      this.refreshFavorite(source)
      wx.showToast({ title: favorited ? '已取消收藏' : '已收藏', icon: 'none' })
    } catch (_) {
      this.setData({ favoriteError: '收藏保存失败，请重试。' })
    }
  },
})
