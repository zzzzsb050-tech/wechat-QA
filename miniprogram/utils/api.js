function httpError(statusCode) {
  if (statusCode === 404) return '未找到这份资料或页码，请返回列表重试。'
  if (statusCode === 422 || statusCode === 400) return '输入或页码无效，请检查后重试。'
  return '服务暂时不可用，请稍后重试。'
}

function request(path, {
  method = 'GET', data, timeout = 12000, headers = {}, describeError = httpError,
  apiBase = getApp().globalData.apiBase,
} = {}) {
  return new Promise((resolve, reject) => {
    wx.request({
      url: `${apiBase}${path}`,
      method,
      data,
      timeout,
      header: { 'content-type': 'application/json', ...headers },
      success(response) {
        if (response.statusCode >= 200 && response.statusCode < 300) {
          resolve(response.data)
        } else {
          const error = new Error(describeError(response.statusCode))
          error.statusCode = response.statusCode
          reject(error)
        }
      },
      fail(reason) {
        const timedOut = /timeout|timed out/i.test(reason?.errMsg || '')
        reject(new Error(timedOut ? '请求超时，请检查网络后重试。' : '连接服务失败，请检查网络或重试。'))
      },
    })
  })
}

function listMaterials() {
  return request('/api/materials')
}

function getMaterial(id) {
  return request(`/api/materials/${encodeURIComponent(id)}`)
}

function getSource(id, page) {
  return request(`/api/materials/${encodeURIComponent(id)}/pages/${page}`)
}

function searchMaterials(query) {
  return request('/api/search', {
    method: 'POST',
    data: { query },
  })
}

module.exports = { listMaterials, getMaterial, getSource, searchMaterials, request }
