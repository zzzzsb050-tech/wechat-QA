const chatRoute = 'pages/ask/index'

function openChat(documentId) {
  const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : []
  const index = pages.findIndex(page => page.route === chatRoute)
  if (index < 0) {
    const query = documentId ? `?id=${encodeURIComponent(documentId)}` : ''
    wx.navigateTo({ url: `/${chatRoute}${query}` })
    return
  }
  if (documentId !== undefined) pages[index].setChatScope(documentId)
  const delta = pages.length - 1 - index
  if (delta > 0) wx.navigateBack({ delta })
}

// Return to an existing collection instead of stacking collection / reader cycles.
function openSection(name) {
  const route = `pages/${name}/index`
  const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : []
  const index = pages.findIndex(page => page.route === route)
  if (index < 0) wx.navigateTo({ url: `/${route}` })
  else if (index < pages.length - 1) wx.navigateBack({ delta: pages.length - 1 - index })
}

module.exports = { openChat, openSection }
