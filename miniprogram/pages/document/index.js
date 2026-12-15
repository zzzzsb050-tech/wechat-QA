const { getDocument, deleteDocument, renameDocument } = require('../../utils/workspace')
const { displayDocument, evidencePath, excerpt, filterKey, clearPosition } = require('../../utils/documents')
const { openChat } = require('../../utils/chat')

const { forgetDocument } = require('../../utils/favorites')
const pageSize = 6

Page({
  data: {
    record: null, chunks: [], loading: false, deleting: false, error: '',
    filter: '', pageIndex: 0, ranges: [], matchCount: 0, currentChunk: '',
    editing: false, nameDraft: '', saving: false, nameError: '', pendingDelete: false,
  },

  onLoad(options) {
    this.documentId = options.id
    this.initialChunk = options.chunk
    return this.loadDocument()
  },

  async loadDocument() {
    if (this.data.loading) return
    if (!this.documentId) {
      this.setData({ error: '未选择需查看的资料。' })
      return
    }
    this.setData({ loading: true, error: '' })
    try {
      const { chunks, ...record } = await getDocument(this.documentId)
      // The complete original stays outside setData. Only one small index page reaches WXML.
      this.allChunks = chunks
      this.setData({ record: displayDocument(record) })
      this.revealChunk(this.initialChunk)
    } catch (error) {
      this.setData({ error: error.message })
    } finally {
      this.setData({ loading: false }, () => {
        if (this.data.currentChunk && typeof wx.pageScrollTo === 'function') {
          wx.pageScrollTo({ selector: '.located', offsetTop: -64, duration: 160 })
        }
      })
    }
  },

  showIndex(filter, pageIndex = 0, currentChunk = '') {
    const query = filter.trim().toLowerCase()
    // An explicit page number is a location. Don't pick a different page just
    // because it mentions that page in the table of contents.
    const location = /^第?(\d+)(页|张(?:幻灯片)?)$/.exec(filterKey(query))
    const label = location && ('第' + Number(location[1]) + (location[2] === '页' ? '页' : '张幻灯片'))
    const matches = query ? this.allChunks.filter(chunk => label
      ? chunk.locator.replace(/\s+/g, '').startsWith(label)
      : chunk.locator.toLowerCase().includes(query) || chunk.text.toLowerCase().includes(query)
    ) : this.allChunks
    const ranges = Array.from({ length: Math.ceil(matches.length / pageSize) }, (_, i) =>
      '第 ' + (i * pageSize + 1) + '–' + Math.min((i + 1) * pageSize, matches.length) + ' 段')
    const index = Math.max(0, Math.min(pageIndex, ranges.length - 1))
    const start = index * pageSize
    const chunks = matches.slice(start, start + pageSize).map(({ id, locator, text }) => ({
      id, locator, preview: excerpt(text.replace(/\s+/g, ' ').trim(), label ? '' : query, 105),
    }))
    this.setData({ chunks, filter, pageIndex: index, ranges, matchCount: matches.length, currentChunk })
  },

  revealChunk(id) {
    const position = id ? this.allChunks.findIndex(chunk => chunk.id === id) : 0
    this.showIndex('', Math.floor(Math.max(0, position) / pageSize), position >= 0 && id || '')
  },

  resetScroll() {
    if (typeof wx.pageScrollTo === 'function') wx.pageScrollTo({ scrollTop: 0, duration: 150 })
  },

  onFilter(event) { this.showIndex(event.detail.value) },
  clearFilter() { this.showIndex('') },

  changeIndex(event) {
    const index = event.currentTarget.dataset.delta !== undefined
      ? this.data.pageIndex + Number(event.currentTarget.dataset.delta) : Number(event.detail.value)
    if (!Number.isInteger(index) || index < 0 || index >= this.data.ranges.length) return
    this.showIndex(this.data.filter, index)
    this.resetScroll()
  },

  editName() {
    if (this.data.saving || this.data.deleting || this.data.pendingDelete) return
    this.setData({ editing: true, nameDraft: this.data.record.name, nameError: '' })
  },

  onNameInput(event) { this.setData({ nameDraft: event.detail.value, nameError: '' }) },
  cancelRename() { this.setData({ editing: false, nameDraft: '', nameError: '' }) },

  async saveName() {
    if (!this.data.editing || this.data.saving || this.data.deleting) return
    const name = this.data.nameDraft.normalize('NFKC').trim().replace(/\s+/g, ' ')
    if (!name || /^\.\.?$/.test(name) || /[\\/\x00-\x1f]/.test(name) || name.length > 128) {
      this.setData({ nameError: '请输入 1 至 128 个字符的文件名，不能包含路径。' })
      return
    }
    if (name === this.data.record.name) return this.cancelRename()
    this.setData({ saving: true, nameError: '' })
    try {
      const record = await renameDocument(this.documentId, name)
      this.setData({ record: displayDocument(record) })
      this.cancelRename()
      wx.showToast({ title: '已重命名', icon: 'none' })
    } catch (error) {
      this.setData({ nameError: error.message })
    } finally {
      this.setData({ saving: false })
    }
  },

  openExcerpt(event) {
    wx.navigateTo({ url: evidencePath(this.documentId, event.currentTarget.dataset.id) })
  },

  askDocument() {
    openChat(this.documentId)
  },

  confirmDelete() {
    if (!this.data.record || this.data.deleting || this.data.saving || this.data.editing) return
    this.setData({ pendingDelete: true, error: '' })
  },

  keepDocument() {
    if (!this.data.deleting) this.setData({ pendingDelete: false })
  },

  onHide() {
    if (this.data.pendingDelete) this.keepDocument()
  },

  async removeDocument() {
    if (!this.data.pendingDelete || this.data.deleting || this.data.record?.id !== this.documentId) return
    this.setData({ deleting: true, error: '' })
    try {
      await deleteDocument(this.documentId)
      this.allChunks = []
      this.setData({ record: null, chunks: [] })
      try {
        forgetDocument(this.documentId)
        clearPosition(this.documentId)
        wx.showToast({ title: '资料已删除', icon: 'none' })
      } catch (_) {
        wx.showToast({ title: '资料已删除，本机记录清理失败', icon: 'none' })
      }
      const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : []
      let destination = pages.length - 1
      while (destination >= 0 && pages[destination].documentId === this.documentId) destination--
      const openLibrary = () => wx.reLaunch({ url: '/pages/library/index' })
      if (pages.length && destination < 0) {
        openLibrary()
      } else {
        const delta = pages.length ? pages.length - 1 - destination : 1
        if (delta > 0) wx.navigateBack({ delta, fail: openLibrary })
      }
    } catch (error) {
      this.setData({ error: error.message })
    } finally {
      this.setData({ deleting: false, pendingDelete: false })
    }
  },
})
