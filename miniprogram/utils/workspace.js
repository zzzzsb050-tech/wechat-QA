const { request } = require('./api')

const legacyTokenKey = 'wechat-qa:workspace:v1'
const legacyApiBase = 'http://127.0.0.1:8765'
const sessionRequests = new Map()

function workspaceApiBase(address = getApp().globalData.apiBase) {
  const match = /^(https?):\/\/([^/?#@\\\s]+)(\/[^?#\\\s]*)?$/i.exec(String(address).trim())
  if (!match) throw new Error('请检查资料服务地址。')
  const scheme = match[1].toLowerCase()
  const authority = match[2].toLowerCase().replace(scheme === 'https' ? /:443$/ : /:80$/, '')
  const path = (match[3] || '').replace(/\/+$/, '')
  return `${scheme}://${authority}${path}`
}

function describeWorkspaceError(status) {
  if (status === 401) return '当前资料空间的凭证无效。请检查是否连接到了原后端。'
  if (status === 403) return '当前资料空间未获准执行这项操作。'
  if (status === 404) return '资料或引文不存在，请返回列表查看。'
  if (status === 409) return '资料或配置有冲突，请检查后重试。'
  if (status === 413) return '文件超过服务器的导入大小限制。'
  if (status === 415) return '这种文件格式不在导入范围内。'
  if (status === 429) return '请求太频繁，请稍等后重试。'
  if (status === 422 || status === 400) return '提交的内容无法处理，请检查格式或设置后重试。'
  if (status === 502 || status === 504) return '模型服务暂时未响应，请检查模型设置后重试。'
  return '资料服务暂时不可用，请稍后重试。'
}

async function workspaceToken(apiBase) {
  const tokenKey = workspaceTokenKey(apiBase)
  const existingToken = wx.getStorageSync(tokenKey)
  if (existingToken) return existingToken
  // The old key has no server identity. Bind it only to the known legacy endpoint.
  const configuredLegacyBase = getApp().globalData.legacyWorkspaceApiBase || legacyApiBase
  if (apiBase === workspaceApiBase(configuredLegacyBase)) {
    const legacyToken = wx.getStorageSync(legacyTokenKey)
    if (legacyToken) {
      wx.setStorageSync(tokenKey, legacyToken)
      return legacyToken
    }
  }
  return createWorkspaceSession(apiBase)
}

function workspaceTokenKey(apiBase) {
  return `wechat-qa:workspace:v2:${encodeURIComponent(apiBase)}`
}

function createWorkspaceSession(apiBase) {
  if (!sessionRequests.has(apiBase)) {
    const pending = request('/api/session', { apiBase, method: 'POST', data: {}, describeError: describeWorkspaceError })
      .then(({ token }) => {
        if (typeof token !== 'string' || !token) throw new Error('无法取得当前资料空间的凭证。')
        wx.setStorageSync(workspaceTokenKey(apiBase), token)
        return token
      })
      .finally(() => { sessionRequests.delete(apiBase) })
    sessionRequests.set(apiBase, pending)
  }
  return sessionRequests.get(apiBase)
}

function resetWorkspaceSession() {
  return createWorkspaceSession(workspaceApiBase())
}

async function workspaceRequest(path, options = {}) {
  const apiBase = workspaceApiBase()
  const token = await workspaceToken(apiBase)
  return request(path, {
    ...options,
    apiBase,
    headers: { Authorization: `Bearer ${token}` },
    describeError: describeWorkspaceError,
  })
}

function getProviders() {
  return request('/api/providers', { apiBase: workspaceApiBase(), describeError: describeWorkspaceError })
}

function getSettings() {
  return workspaceRequest('/api/settings')
}

function saveSettings(data) {
  return workspaceRequest('/api/settings', { method: 'PUT', data })
}

function testModel() {
  return workspaceRequest('/api/settings/test', { method: 'POST', timeout: 45000 })
}

function listDocuments() {
  return workspaceRequest('/api/documents')
}

function getDocument(id) {
  return workspaceRequest(`/api/documents/${encodeURIComponent(id)}`)
}

function renameDocument(id, name) {
  return workspaceRequest(`/api/documents/${encodeURIComponent(id)}`, { method: 'PUT', data: { name } })
}

function deleteDocument(id) {
  return workspaceRequest(`/api/documents/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

function getCitation(documentId, chunkId) {
  const documentPath = encodeURIComponent(documentId)
  const chunkPath = encodeURIComponent(chunkId)
  return workspaceRequest(`/api/documents/${documentPath}/chunks/${chunkPath}`)
}

function askDocuments(data) {
  return workspaceRequest('/api/ask', { method: 'POST', data, timeout: 60000 })
}

function searchDocuments(data) {
  return workspaceRequest('/api/documents/search', { method: 'POST', data })
}

async function uploadDocument(file, onProgress) {
  const apiBase = workspaceApiBase()
  const token = await workspaceToken(apiBase)
  return new Promise((resolve, reject) => {
    const task = wx.uploadFile({
      url: `${apiBase}/api/documents`,
      name: 'file',
      filePath: file.path,
      formData: { filename: file.name },
      header: { Authorization: `Bearer ${token}` },
      timeout: 120000,
      success(response) {
        let result
        try {
          result = JSON.parse(response.data)
        } catch (_) {
          // The server can return non-JSON content when a proxy rejects a request.
        }
        if (response.statusCode < 200 || response.statusCode >= 300) {
          const detail = typeof result?.detail === 'string' ? result.detail.trim() : ''
          reject(new Error(detail || describeWorkspaceError(response.statusCode)))
          return
        }
        if (typeof result?.id === 'string' && result.id) resolve(result)
        else reject(new Error('无法读取上传结果，请在资料列表检查。'))
      },
      fail() { reject(new Error('上传失败，请检查网络后重试。')) },
    })
    if (task && onProgress) task.onProgressUpdate(event => onProgress(event.progress))
  })
}

module.exports = {
  getProviders, getSettings, saveSettings, testModel, listDocuments, getDocument, resetWorkspaceSession,
  renameDocument, deleteDocument, getCitation, askDocuments, searchDocuments, uploadDocument,
}
