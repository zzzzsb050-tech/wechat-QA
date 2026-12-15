const { searchMaterials } = require('../../utils/api')
const { excerpt } = require('../../utils/documents')

Page({
  data: {
    query: '', loading: false, error: '', hasSearched: false, results: [], searchedQuery: '',
    suggestions: ['FastAPI', '合法域名', '索引'], canRetry: false,
  },

  onQueryInput(event) {
    if (this.data.loading) return
    this.setData({ query: event.detail.value, error: '', canRetry: false, hasSearched: false, results: [] })
  },

  clearQuery() { this.onQueryInput({ detail: { value: '' } }) },
  tryExample(event) {
    if (this.data.loading) return
    this.onQueryInput({ detail: { value: event.currentTarget.dataset.query } })
    return this.onSearch()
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

    this.setData({ loading: true, error: '', hasSearched: false, canRetry: false })
    try {
      const response = await searchMaterials(query)
      const results = response.results.map(item => ({
        ...item, key: `${item.materialId}:${item.page}`, snippet: excerpt(item.excerpt, query, 220),
      }))
      this.setData({
        results,
        searchedQuery: response.query,
        hasSearched: true,
      })
    } catch (error) {
      this.setData({ error: error.message, canRetry: true })
    } finally {
      this.setData({ loading: false })
    }
  },

  openResult(event) {
    const { id, page } = event.currentTarget.dataset
    wx.navigateTo({ url: `/pages/source/index?id=${encodeURIComponent(id)}&page=${page}` })
  },
})
