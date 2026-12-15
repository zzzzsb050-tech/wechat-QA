const { listDocuments, getSettings } = require('../../utils/workspace')
const { listFavorites } = require('../../utils/favorites')
const { openSection } = require('../../utils/chat')

Page({
  data: {
    loading: false, count: null, chunks: null, bookmarks: null, configured: null,
    model: '', error: '', favoriteError: '',
  },

  onShow() { return this.refresh() },

  refreshFavorites(documents) {
    try {
      this.setData({ bookmarks: listFavorites(documents).length, favoriteError: '' })
    } catch (_) {
      this.setData({ bookmarks: null, favoriteError: '无法读取本机收藏。' })
    }
  },

  async refresh() {
    const run = {}
    this.current = run
    this.setData({ loading: true, error: '', count: null, chunks: null, configured: null, model: '' })
    this.refreshFavorites([])
    const read = async (request, apply) => {
      try {
        const result = await request()
        if (this.current === run) apply(result)
      } catch (err) {
        if (this.current === run) this.setData({ error: err.message })
      }
    }
    await Promise.all([
      read(listDocuments, ({ documents }) => {
        this.setData({ count: documents.length, chunks: documents.reduce((sum, doc) => sum + doc.chunk_count, 0) })
        this.refreshFavorites(documents)
      }),
      read(getSettings, settings => this.setData({ configured: settings.has_api_key, model: settings.model })),
    ])
    if (this.current === run) this.setData({ loading: false })
  },

  visit(event) { openSection(event.currentTarget.dataset.page) },
})
