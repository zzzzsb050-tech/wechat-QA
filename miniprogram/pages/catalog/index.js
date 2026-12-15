const { listMaterials } = require('../../utils/api')
const { openSection } = require('../../utils/chat')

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
    openSection('search')
  },

  openFavorites() {
    openSection('favorites')
  },

  openMaterial(event) {
    const id = event.currentTarget.dataset.id
    wx.navigateTo({ url: `/pages/material/index?id=${encodeURIComponent(id)}` })
  },
})
