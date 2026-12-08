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
  return citations.map(({ id, document_id, document_name, locator, text }, index) => ({
    id, document_id, document_name, locator, number: index + 1,
    preview: text.length > 280 ? `${text.slice(0, 280)}…` : text,
  }))
}

Page({
  data: {
    question: '', turns: [], pendingTurnId: 0, composerError: '', keyboardHeight: 0,
    latestAnchor: '', scrollTarget: '', scopeId: '', scopeName: allDocuments.name,
    scopeIndex: 0, scopes: [allDocuments], scopeMissing: false, setupLoading: false,
    ready: false, setupError: '', hasKey: false,
  },

  onLoad(options = {}) {
    this.nextTurnId = 0
    this.nextAnchor = 0
    if (options.id) this.setChatScope(options.id)
  },

  onShow() {
    return this.loadScope()
  },

  onHide() {
    if (this.data.keyboardHeight) this.setData({ keyboardHeight: 0 })
  },

  updateScope(scopes, scopeId) {
    const scopeIndex = scopes.findIndex(scope => scope.id === scopeId)
    return {
      scopes, scopeId, scopeIndex: Math.max(0, scopeIndex), scopeMissing: scopeIndex < 0,
      scopeName: scopeIndex < 0 ? '所选资料不可用' : scopes[scopeIndex].name,
    }
  },

  async loadScope() {
    if (this.data.setupLoading) return
    this.setData({ setupLoading: true, setupError: '' })
    try {
      const [{ documents }, settings] = await Promise.all([listDocuments(), getSettings()])
      const scopes = [allDocuments, ...documents.map(({ id, name }) => ({ id, name }))]
      this.setData({
        ...this.updateScope(scopes, this.data.scopeId), ready: true, hasKey: settings.has_api_key,
      })
    } catch (error) {
      this.setData({ ready: false, setupError: error.message })
    } finally {
      this.setData({ setupLoading: false })
    }
  },

  setChatScope(scopeId) {
    this.setData({ ...this.updateScope(this.data.scopes, scopeId), composerError: '' })
  },

  onScopeChange(event) {
    const scope = this.data.scopes[Number(event.detail.value)]
    if (scope) this.setChatScope(scope.id)
  },

  onQuestionInput(event) {
    this.setData({ question: event.detail.value, composerError: '' })
  },

  onKeyboardHeightChange(event) {
    const height = Math.max(0, Number(event.detail.height) || 0)
    if (height !== this.data.keyboardHeight) this.setData({ keyboardHeight: height })
  },

  onComposerBlur() {
    if (this.data.keyboardHeight) this.setData({ keyboardHeight: 0 })
  },

  openLibrary() {
    wx.navigateTo({ url: '/pages/library/index' })
  },

  openSettings() {
    wx.navigateTo({ url: '/pages/settings/index' })
  },

  openSamples() {
    wx.navigateTo({ url: '/pages/catalog/index' })
  },

  onAsk() {
    return this.startTurn('ask')
  },

  onSearch() {
    return this.startTurn('search')
  },

  checkSetup(action) {
    if (!this.data.ready) return '资料或模型设置还没有读取成功。'
    if (action === 'ask' && !this.data.hasKey) return '请先在模型设置中保存 API 密钥。'
    return ''
  },

  startTurn(action) {
    if (this.data.pendingTurnId) return
    const question = this.data.question.trim()
    let error = this.checkSetup(action)
    if (!question || question.length > 500 || !/[a-z0-9\u3400-\u9fff]/i.test(question.normalize('NFKC'))) {
      error = '请输入 500 字以内且包含文字或数字的内容。'
    } else if (this.data.ready && (this.data.scopeMissing || this.data.scopes.length < 2)) {
      error = '请选择有效的文档，或先导入资料。'
    }
    if (error) {
      this.setData({ composerError: error })
      return
    }

    const { scopeId, scopeName } = this.data
    const turn = {
      id: ++this.nextTurnId, question, action, scopeId, scopeName, status: 'pending',
      citations: [], answerParts: [], error: '',
    }
    this.scrollToLatest({
      turns: [...this.data.turns, turn], pendingTurnId: turn.id, question: '',
      composerError: '', keyboardHeight: 0,
    })
    if (typeof wx.hideKeyboard === 'function') wx.hideKeyboard()
    return this.executeTurn(turn)
  },

  retryTurn(event) {
    if (this.data.pendingTurnId) return
    const turn = this.getTurn(event.currentTarget.dataset.turn)
    if (!turn || turn.status !== 'error') return
    const error = this.checkSetup(turn.action)
    if (error) {
      this.setData({ composerError: error })
      return
    }
    this.updateTurn(turn.id, { status: 'pending', error: '' }, turn.id)
    return this.executeTurn(turn)
  },

  async executeTurn(turn) {
    const scope = turn.scopeId ? { document_ids: [turn.scopeId] } : {}
    let result
    try {
      if (turn.action === 'ask') {
        const response = await askDocuments({ question: turn.question, ...scope })
        const citations = numberCitations(response.citations)
        const parts = answerParts(response.answer || '', citations.length)
        const grounded = response.status === 'answered' && parts.some(part => part.number)
        const status = grounded ? 'answered' : response.status === 'no_evidence' ? 'no_evidence' : 'uncited'
        result = { status, citations, answerParts: grounded ? parts : [] }
      } else {
        const { results } = await searchDocuments({ query: turn.question, ...scope })
        result = { status: results.length ? 'found' : 'no_evidence', citations: numberCitations(results) }
      }
    } catch (error) {
      result = { status: 'error', error: error.message }
    }
    this.updateTurn(turn.id, result, 0)
  },

  updateTurn(id, changes, pendingTurnId) {
    const turns = this.data.turns.map(turn => turn.id === id ? { ...turn, ...changes } : turn)
    const state = { turns, pendingTurnId }
    if (turns[turns.length - 1].id === id) this.scrollToLatest(state)
    else this.setData(state)
  },

  scrollToLatest(state) {
    const latestAnchor = `chat-end-${++this.nextAnchor}`
    this.setData({ ...state, latestAnchor }, () => {
      if (this.data.latestAnchor === latestAnchor) this.setData({ scrollTarget: latestAnchor })
    })
  },

  getTurn(id) {
    return this.data.turns.find(turn => turn.id === Number(id))
  },

  openCitation(event) {
    const { turn, number } = event.currentTarget.dataset
    const result = this.getTurn(turn)
    const citation = result?.citations[Number(number) - 1]
    if (citation) wx.navigateTo({ url: evidencePath(citation.document_id, citation.id, number) })
  },
})
