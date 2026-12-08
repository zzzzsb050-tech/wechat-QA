const path = require('node:path')

const mini = path.resolve(__dirname, '../../miniprogram')

function setupWx(dispatch, storage = new Map()) {
  const requests = []
  const routes = []
  const toasts = []
  global.getApp = () => ({ globalData: { apiBase: 'http://test.school' } })
  global.wx = {
    request(options) {
      requests.push(options)
      dispatch(options)
    },
    navigateTo({ url }) { routes.push(url) },
    showToast(options) { toasts.push(options.title) },
    getStorageSync(key) { return structuredClone(storage.get(key)) },
    setStorageSync(key, value) { storage.set(key, structuredClone(value)) },
  }
  return { requests, routes, toasts, storage }
}

function page(name) {
  const filename = path.join(mini, 'pages', name, 'index.js')
  let definition
  global.Page = value => { definition = value }
  delete require.cache[require.resolve(filename)]
  require(filename)
  return {
    ...definition,
    data: structuredClone(definition.data),
    setData(changes, callback) {
      for (const [key, value] of Object.entries(changes)) {
        const indexed = /^(\w+)\[(\d+)\]$/.exec(key)
        if (indexed) this.data[indexed[1]][Number(indexed[2])] = value
        else this.data[key] = value
      }
      if (callback) callback.call(this)
    },
  }
}

function tap(dataset) {
  return { currentTarget: { dataset } }
}

function input(value) {
  return { detail: { value } }
}

function success(request, data) {
  request.success({ statusCode: 200, data })
}

module.exports = { mini, setupWx, page, tap, input, success }
