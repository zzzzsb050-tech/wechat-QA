const { listDocuments, uploadDocument } = require('../../utils/workspace')
const { displayDocument } = require('../../utils/documents')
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
  const extension = file.name.split('.').pop().toLowerCase()
  if (!extensions.includes(extension)) return '格式不在支持范围内'
  if (file.size > fileLimit) return '超过 50 MB 限制'
  if (file.size === 0) return '文件为空'
  return ''
}

Page({
  data: {
    documents: [], loading: false, error: '', choosing: false, uploading: false,
    uploads: [], uploadError: '',
  },

  onShow() {
    return this.loadDocuments()
  },

  async loadDocuments() {
    this.setData({ loading: true, error: '' })
    const request = listDocuments()
    this.documentRequest = request
    try {
      const { documents } = await request
      if (this.documentRequest === request) this.setData({ documents: documents.map(displayDocument) })
    } catch (error) {
      if (this.documentRequest === request) this.setData({ error: error.message })
    } finally {
      if (this.documentRequest === request) this.setData({ loading: false })
    }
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

    const entries = files.map((file, index) => ({ key: index, name: file.name, percent: 0, status: '等待导入' }))
    const update = (index, changes) => {
      entries[index] = { ...entries[index], ...changes }
      this.setData({ uploads: entries.slice() })
    }
    this.setData({ uploading: true, uploads: entries.slice() })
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
          await uploadDocument(file, percent => update(index, {
            percent, status: percent >= 100 ? '正在提取原文' : '正在上传',
          }))
          update(index, { percent: 100, status: '已导入', success: true })
        } catch (error) {
          update(index, { status: error.message, failed: true })
        }
      }
      await this.loadDocuments()
    } finally {
      this.setData({ uploading: false })
    }
  },

  openDocument(event) {
    const id = event.currentTarget.dataset.id
    wx.navigateTo({ url: `/pages/document/index?id=${encodeURIComponent(id)}` })
  },

  openAsk() {
    openChat()
  },
})
