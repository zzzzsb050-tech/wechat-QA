const {
  askDocuments, searchDocuments, listDocuments, getSettings, resetWorkspaceSession,
} = require('../../utils/workspace')
const { evidencePath } = require('../../utils/documents')

const allDocuments = { id: '', name: '全部我的资料' }
const maxVisibleTurns = 32
const keepPreviousTurns = 24
const maxHistoryCharacters = 80 * 1024

function legacyAnswerParts(answer, citationCount) {
  return answer.split(/(\[\d+\])/).filter(Boolean).map((value, key) => {
    const reference = value.match(/^\[([1-9]\d*)\]$/)
    const number = reference ? Number(reference[1]) : 0
    return { key, value, number: number <= citationCount ? number : 0 }
  })
}

function structuredAnswerParts(parts, citationCount) {
  if (!Array.isArray(parts)) return []
  return parts.filter(part => typeof part?.text === 'string').map(({ text, number }, key) => ({
    key, value: text,
    number: Number.isInteger(number) && number > 0 && number <= citationCount ? number : 0,
  }))
}

function historyPageStart(turns, end, limit = maxVisibleTurns) {
  let start = end
  let characters = 0
  // Bound every full-page update using a conservative estimate of its UTF-8 size.
  while (start > 0 && end - start < limit) {
    characters += JSON.stringify(turns[start - 1]).length
    if (characters > maxHistoryCharacters && start < end) break
    start -= 1
  }
  return start
}

function numberCitations(citations) {
  return citations.map(({ id, document_id, document_name, locator, text }, index) => ({
    id, document_id, document_name, locator, number: index + 1,
    preview: text.length > 280 ? `${text.slice(0, 280)}…` : text,
  }))
}

Page({
  data: {
    question: '', turns: [], hasOlderTurns: false, archiveStart: -1,
    pendingTurnId: 0, composerError: '', keyboardHeight: 0,
    latestAnchor: '', scrollTarget: '', scopeId: '', scopeName: allDocuments.name,
    scopeIndex: 0, scopes: [allDocuments], scopeMissing: false, setupLoading: false,
    ready: false, modelReady: false, hasKey: false, setupError: '', setupAuthError: false, resettingWorkspace: false,
  },

  onLoad(options = {}) {
    this.nextTurnId = 0
    this.nextAnchor = 0
    this.archivedTurns = []
    this.latestTurns = null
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
    if (this.data.resettingWorkspace) return
    const request = {}
    this.scopeRequest = request
    this.setData({
      setupLoading: true, setupError: '', setupAuthError: false, ready: false, modelReady: false, hasKey: false,
    })
    let documentsError, modelError
    const update = (patch) => {
      if (this.scopeRequest !== request) return
      const authError = [documentsError, modelError].find(error => error?.statusCode === 401)
      if (authError) {
        this.setData({ ready: false, modelReady: false, hasKey: false, setupError: authError.message, setupAuthError: true })
        return
      }
      const setupError = documentsError?.message || (modelError ? '暂时无法读取模型设置，请重试。' : '')
      this.setData({ ...patch, setupError })
    }
    const documentsRequest = listDocuments().then(({ documents }) => {
      const scopes = [allDocuments, ...documents.map(({ id, name }) => ({ id, name }))]
      update({ ...this.updateScope(scopes, this.data.scopeId), ready: true })
    }).catch(error => {
      documentsError = error
      update({ ready: false })
    })
    const modelRequest = getSettings().then(settings => {
      update({ modelReady: true, hasKey: settings.has_api_key })
    }).catch(error => {
      modelError = error
      update({ modelReady: false, hasKey: false })
    })
    await Promise.all([documentsRequest, modelRequest])
    if (this.scopeRequest === request) this.setData({ setupLoading: false })
  },

  confirmResetWorkspace() {
    if (!this.data.setupAuthError || this.data.resettingWorkspace || this.data.pendingTurnId) return
    wx.showModal({
      title: '创建新资料空间',
      content: '本机将改用新空间，无法再通过当前凭证打开旧空间。当前聊天会清空。',
      confirmText: '创建',
      success: ({ confirm }) => { if (confirm) this.resetWorkspace() },
    })
  },

  async resetWorkspace() {
    if (!this.data.setupAuthError || this.data.resettingWorkspace || this.data.pendingTurnId) return
    this.setData({ resettingWorkspace: true })
    try {
      await resetWorkspaceSession()
      this.archivedTurns = []
      this.latestTurns = null
      this.setData({
        ...this.updateScope([allDocuments], ''), turns: [], hasOlderTurns: false, archiveStart: -1,
        latestAnchor: '', scrollTarget: '', composerError: '',
      })
    } catch (error) {
      this.setData({ setupError: error.message })
      return
    } finally {
      this.setData({ resettingWorkspace: false })
    }
    return this.loadScope()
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

  showEarlierTurns() {
    const { archiveStart, pendingTurnId, turns } = this.data
    if (pendingTurnId || !this.archivedTurns.length || archiveStart === 0) return
    if (archiveStart < 0) {
      const latestStart = historyPageStart(turns, turns.length)
      this.archivedTurns.push(...turns.slice(0, latestStart))
      this.latestTurns = turns.slice(latestStart)
    }
    const end = archiveStart < 0 ? this.archivedTurns.length : archiveStart
    const start = historyPageStart(this.archivedTurns, end)
    this.scrollToLatest({ turns: this.archivedTurns.slice(start, end), archiveStart: start, keyboardHeight: 0 })
    if (typeof wx.hideKeyboard === 'function') wx.hideKeyboard()
  },

  showLatestTurns() {
    if (this.data.archiveStart < 0 || this.data.pendingTurnId) return
    const turns = this.latestTurns
    this.latestTurns = null
    this.scrollToLatest({ turns, archiveStart: -1 })
  },

  checkSetup(action) {
    if (!this.data.ready) return '资料还没有读取成功。'
    if (action === 'ask' && !this.data.modelReady) return '模型设置还没有读取成功。'
    if (action === 'ask' && !this.data.hasKey) return '请先在模型设置中保存 API 密钥。'
    return ''
  },

  startTurn(action) {
    if (this.data.pendingTurnId || this.data.archiveStart >= 0) return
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
    const turns = this.data.turns
    let append = { [`turns[${turns.length}]`]: turn }
    if (turns.length === maxVisibleTurns) {
      const batch = [...turns, turn]
      const start = historyPageStart(batch, batch.length, keepPreviousTurns + 1)
      this.archivedTurns.push(...batch.slice(0, start))
      append = { turns: batch.slice(start), hasOlderTurns: true }
    }
    this.scrollToLatest({
      ...append, pendingTurnId: turn.id, question: '',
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
        const parts = response.answer_parts === undefined
          ? legacyAnswerParts(response.answer || '', citations.length)
          : structuredAnswerParts(response.answer_parts, citations.length)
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
    const index = this.data.turns.findIndex(turn => turn.id === id)
    if (index < 0) return
    const turn = { ...this.data.turns[index], ...changes }
    if (this.data.archiveStart >= 0) this.archivedTurns[this.data.archiveStart + index] = turn
    const state = { [`turns[${index}]`]: turn, pendingTurnId }
    if (index === this.data.turns.length - 1) this.scrollToLatest(state)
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
