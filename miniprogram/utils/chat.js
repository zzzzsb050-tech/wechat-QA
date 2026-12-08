const chatRoute = 'pages/ask/index'

function openChat(documentId) {
  const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : []
  const index = pages.findIndex(page => page.route === chatRoute)
  if (index < 0) {
    const query = documentId ? `?id=${encodeURIComponent(documentId)}` : ''
    wx.navigateTo({ url: `/${chatRoute}${query}` })
    return
  }
  if (documentId) pages[index].setChatScope(documentId)
  const delta = pages.length - 1 - index
  if (delta > 0) wx.navigateBack({ delta })
}

module.exports = { openChat }
