const { askDocuments, searchDocuments, listDocuments, getSettings } = require('../../utils/workspace')
const { evidencePath } = require('../../utils/documents')

const allDocuments = { id: '', name: '全部我的资料' }

function answerParts(answer, citationCount) {
  return answer.split(/(\[\d+\])/).filter(Boolean).map((value, key) => {
    const reference = value.match(/^\[([1-9]\d*)\]$/)
    const number = reference ? Number(reference[1]) : 0
    return { key, value, number: number <= citationCount ? number : 0 }
  })
}

function numberCitations(citations) {
  return citations.map((citation, index) => ({ ...citation, number: index + 1 }))
}

Page({
  data: {
    question: '', submittedQuestion: '', scopeId: '', scopeName: allDocuments.name, scopeIndex: 0,
    scopes: [allDocuments], scopeMissing: false, ready: false, setupError: '', hasKey: false,
    loading: false, action: 'ask', status: '', error: '', requestFailed: false, citations: [], answerParts: [],
  },

  onLoad(options) {
    this.setData({ scopeId: options.id || '' })
  },

  onShow() {
    return this.loadScope()
  },

  async loadScope() {
    this.setData({ ready: false, setupError: '' })
    try {
      const [{ documents }, settings] = await Promise.all([listDocuments(), getSettings()])
      const scopes = [allDocuments, ...documents.map(({ id, name }) => ({ id, name }))]
      const scopeIndex = scopes.findIndex(item => item.id === this.data.scopeId)
      const currentScope = scopes[scopeIndex]
      this.setData({
        scopes, scopeIndex: Math.max(0, scopeIndex), ready: true, hasKey: settings.has_api_key,
        scopeMissing: !currentScope, scopeName: currentScope ? currentScope.name : '所选资料已移除',
      })
    } catch (error) {
      this.setData({ setupError: error.message })
    }
  },

  onQuestionInput(event) {
    this.setData({ question: event.detail.value, error: '', requestFailed: false })
  },

  onScopeChange(event) {
    const scopeIndex = Number(event.detail.value)
    const scope = this.data.scopes[scopeIndex]
    if (!scope) return
    this.setData({ scopeIndex, scopeId: scope.id, scopeName: scope.name, scopeMissing: false, status: '', error: '', requestFailed: false })
  },

  openLibrary() {
    wx.navigateTo({ url: '/pages/library/index' })
  },

  openSettings() {
    wx.navigateTo({ url: '/pages/settings/index' })
  },

  onAsk() {
    return this.run('ask')
  },

  onSearch() {
    return this.run('search')
  },

  retry() {
    return this.run(this.data.action)
  },

  async run(action) {
    if (this.data.loading || !this.data.ready) return
    this.setData({ requestFailed: false })
    const question = this.data.question.trim()
    if (!question || question.length > 500 || !/[a-z0-9\u3400-\u9fff]/i.test(question.normalize('NFKC'))) {
      this.setData({ error: '请输入 500 字以内且包含文字或数字的问题。' })
      return
    }
    if (this.data.scopeMissing || this.data.scopes.length < 2) {
      this.setData({ error: '请选择一份仍在资料库中的文档，或先导入资料。' })
      return
    }
    if (action === 'ask' && !this.data.hasKey) {
      this.setData({ error: '请先在模型设置中保存 API 密钥。' })
      return
    }

    const scope = this.data.scopeId ? { document_ids: [this.data.scopeId] } : {}
    this.setData({ loading: true, action, error: '', status: '', citations: [], answerParts: [], submittedQuestion: question })
    try {
      if (action === 'ask') {
        const response = await askDocuments({ question, ...scope })
        const citations = numberCitations(response.citations)
        const canShowAnswer = response.status === 'answered' && citations.length && response.answer.trim()
        const status = canShowAnswer ? 'answered' : response.status === 'no_evidence' ? 'no_evidence' : 'uncited'
        this.setData({ status, citations, answerParts: canShowAnswer ? answerParts(response.answer, citations.length) : [] })
      } else {
        const { results } = await searchDocuments({ query: question, ...scope })
        this.setData({ status: results.length ? 'found' : 'no_evidence', citations: numberCitations(results) })
      }
    } catch (error) {
      this.setData({ error: error.message, requestFailed: true })
    } finally {
      this.setData({ loading: false })
    }
  },

  openCitation(event) {
    const number = Number(event.currentTarget.dataset.number)
    const citation = this.data.citations[number - 1]
    if (citation) wx.navigateTo({ url: evidencePath(citation.document_id, citation.id, number) })
  },
})
