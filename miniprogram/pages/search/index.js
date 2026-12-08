const { searchMaterials } = require('../../utils/api')

Page({
  data: {
    query: '', loading: false, error: '', hasSearched: false, results: [], searchedQuery: '',
  },

  onQueryInput(event) {
    this.setData({ query: event.detail.value, error: '' })
  },

  async onSearch() {
    if (this.data.loading) return
    const query = this.data.query.trim()
    if (!query) {
      this.setData({ error: '请输入要查找的内容。' })
      return
    }
    if (!/[a-z0-9\u3400-\u9fff]/i.test(query.normalize('NFKC')) || query.length > 120) {
      this.setData({ error: '请输入 120 字以内的中文、英文字母或数字。' })
      return
    }

    this.setData({ loading: true, error: '', hasSearched: false })
    try {
      const response = await searchMaterials(query)
      const results = response.results.map(item => ({
        ...item, key: `${item.materialId}:${item.page}`,
      }))
      this.setData({
        results,
        searchedQuery: response.query,
        hasSearched: true,
      })
    } catch (error) {
      this.setData({ error: error.message })
    } finally {
      this.setData({ loading: false })
    }
  },

  openResult(event) {
    const { id, page } = event.currentTarget.dataset
    wx.navigateTo({ url: `/pages/source/index?id=${encodeURIComponent(id)}&page=${page}` })
  },
})
