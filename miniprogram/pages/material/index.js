const { getMaterial } = require('../../utils/api')

Page({
  data: { material: null, pages: [], loading: false, error: '' },

  onLoad(options) {
    this.materialId = options.id
    return this.loadMaterial()
  },

  async loadMaterial() {
    if (this.data.loading) return
    if (!this.materialId) {
      this.setData({ error: '缺少资料编号，请返回资料库。' })
      return
    }
    this.setData({ loading: true, error: '' })
    try {
      const material = await getMaterial(this.materialId)
      const visiblePageCount = Math.min(10, material.pageCount)
      const pages = Array.from({ length: visiblePageCount }, (_, index) => ({ number: index + 1 }))
      this.setData({ material, pages })
    } catch (error) {
      this.setData({ error: error.message })
    } finally {
      this.setData({ loading: false })
    }
  },

  openPage(event) {
    const page = Number(event.currentTarget.dataset.page)
    wx.navigateTo({ url: `/pages/source/index?id=${encodeURIComponent(this.materialId)}&page=${page}` })
  },
})
