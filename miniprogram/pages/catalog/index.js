const { listMaterials } = require('../../utils/api')
const { openChat } = require('../../utils/chat')

Page({
  data: { materials: [], loading: false, error: '' },

  onLoad() {
    return this.loadMaterials()
  },

  async loadMaterials() {
    if (this.data.loading) return
    this.setData({ loading: true, error: '' })
    try {
      const materials = await listMaterials()
      if (!Array.isArray(materials)) throw new Error('资料列表格式异常，请重试。')
      this.setData({ materials })
    } catch (error) {
      this.setData({ error: error.message })
    } finally {
      this.setData({ loading: false })
    }
  },

  openSearch() {
    wx.navigateTo({ url: '/pages/search/index' })
  },

  openAsk() {
    openChat()
  },

  openLibrary() {
    wx.navigateTo({ url: '/pages/library/index' })
  },

  openSettings() {
    wx.navigateTo({ url: '/pages/settings/index' })
  },

  openFavorites() {
    wx.navigateTo({ url: '/pages/favorites/index' })
  },

  openMaterial(event) {
    const id = event.currentTarget.dataset.id
    wx.navigateTo({ url: `/pages/material/index?id=${encodeURIComponent(id)}` })
  },
})
