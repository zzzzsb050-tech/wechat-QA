const { listDocuments, uploadDocument } = require('../../utils/workspace')
const { displayDocument, filterKey } = require('../../utils/documents')
const { openChat } = require('../../utils/chat')

const extensions = ['pdf', 'docx', 'pptx', 'txt', 'md', 'csv']
const fileLimit = 50 * 1024 * 1024

function selectFiles() {
  return new Promise((resolve, reject) => {
    wx.chooseMessageFile({
      count: 5,
      type: 'file',
      extension: extensions,
      success(result) { resolve(result.tempFiles || []) },
      fail(result) {
        if (String(result.errMsg).includes('cancel')) resolve([])
        else reject(new Error('无法打开微信文件选择器，请重试。'))
      },
    })
  })
}

function invalidFile(file) {
  const extension = /\.([^.]+)$/.exec(file.name || '')?.[1].toLowerCase()
  if (!extensions.includes(extension)) return '格式不在支持范围内'
  if (file.size > fileLimit) return '超过 50 MB 限制'
  if (file.size === 0) return '文件为空'
  return ''
}

Page({
  data: {
    documents: [], loading: false, error: '', choosing: false, uploading: false,
    uploads: [], showUploads: false, uploadError: '', filter: '', visibleDocuments: [], totalSize: '',
  },

  onShow() {
    if (!this.data.uploading && !this.data.choosing && this.data.showUploads) this.dismissUploads()
    return this.loadDocuments()
  },

  async loadDocuments() {
    this.setData({ loading: true, error: '' })
    const request = listDocuments()
    this.documentRequest = request
    try {
      const { documents } = await request
      if (this.documentRequest !== request) return
      const entries = documents.map(displayDocument)
      const total = documents.reduce((sum, doc) => sum + doc.size_bytes, 0)
      const totalSize = total < 1048576 ? Math.ceil(total / 1024) + ' KB' : (total / 1048576).toFixed(1) + ' MB'
      this.setData({ documents: entries, totalSize, ...this.filtered(this.data.filter, entries) })
    } catch (error) {
      if (this.documentRequest === request) this.setData({ error: error.message })
    } finally {
      if (this.documentRequest === request) this.setData({ loading: false })
    }
  },

  filtered(filter, documents = this.data.documents) {
    const query = filterKey(filter)
    return {
      filter, visibleDocuments: documents.filter(doc => filterKey(doc.name).includes(query)
        || filterKey(doc.kind).includes(query)),
    }
  },

  onFilter(event) { this.setData(this.filtered(event.detail.value)) },
  clearFilter() { this.setData(this.filtered('')) },
  dismissUploads() {
    if (!this.data.uploading) this.setData({ showUploads: false, uploads: [], uploadError: '' })
  },

  showImportInfo() {
    wx.showModal({
      title: '导入要求',
      content: '每次最多选 5 份，每份不超过 50 MB。支持文字版 PDF（最多 200 页）、DOCX、PPTX、TXT、MD、CSV。所选文件会上传到当前资料服务。',
      showCancel: false,
      confirmText: '知道了',
    })
  },

  async chooseFiles() {
    if (this.data.choosing || this.data.uploading) return
    if (typeof wx.chooseMessageFile !== 'function') {
      this.setData({ uploadError: '当前微信环境无法打开文件选择器。请在微信中重试。' })
      return
    }

    this.setData({ choosing: true, uploadError: '' })
    let files
    try {
      files = await selectFiles()
    } catch (error) {
      this.setData({ uploadError: error.message })
      return
    } finally {
      this.setData({ choosing: false })
    }
    if (!files.length) return

    const entries = files.map((file, index) => ({ key: index, name: file.name || '未命名文件', percent: 0, status: '等待导入' }))
    const update = (index, changes) => {
      entries[index] = { ...entries[index], ...changes }
      this.setData({ uploads: entries.slice() })
    }
    // Keep the list mounted while successive upload callbacks update it.
    this.setData({ uploading: true, showUploads: true, uploads: entries.slice(), ...this.filtered('') })
    try {
      for (let index = 0; index < files.length; index++) {
        const file = files[index]
        const issue = invalidFile(file)
        if (issue) {
          update(index, { status: issue, failed: true })
          continue
        }
        update(index, { status: '正在上传' })
        try {
          const document = await uploadDocument(file, percent => {
            if (!entries[index].success && !entries[index].failed) {
              update(index, { percent, status: percent >= 100 ? '正在提取原文' : '正在上传' })
            }
          })
          update(index, { id: document.id, percent: 100, status: '已导入', success: true })
        } catch (error) {
          update(index, { status: error.message, failed: true })
        }
      }
      if (entries.some(item => item.success)) await this.loadDocuments()
    } finally {
      this.setData({ uploading: false })
    }
  },

  openDocument(event) {
    const id = event.currentTarget.dataset.id
    wx.navigateTo({ url: `/pages/document/index?id=${encodeURIComponent(id)}` })
  },

  openAsk(event) {
    if (!this.data.uploading) openChat(event.currentTarget.dataset.id || '')
  },
})
