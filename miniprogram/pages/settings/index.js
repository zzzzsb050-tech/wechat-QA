const { getProviders, getSettings, saveSettings, testModel } = require('../../utils/workspace')

Page({
  data: {
    providers: [], providerIndex: 0, providerId: '', providerLabel: '', baseUrl: '', model: '',
    keyVisible: true, hasKey: false, dirty: false, loading: false, saving: false, testing: false,
    keyReentryRequired: false, error: '', status: '',
  },

  onLoad() {
    return this.loadSettings()
  },

  onShow() {
    this.setData({ keyVisible: true })
  },

  onHide() {
    this.apiKeyDraft = ''
    this.setData({ keyVisible: false })
  },

  onUnload() {
    this.apiKeyDraft = ''
  },

  async loadSettings() {
    if (this.data.loading) return
    this.setData({ loading: true, error: '' })
    try {
      const [{ providers }, settings] = await Promise.all([getProviders(), getSettings()])
      if (!providers.length) throw new Error('资料服务未配置可选模型服务商。')
      this.applySettings(settings, providers)
    } catch (error) {
      this.setData({ error: error.message })
    } finally {
      this.setData({ loading: false })
    }
  },

  applySettings(settings, providers = this.data.providers) {
    this.savedSettings = settings
    const providerIndex = Math.max(0, providers.findIndex(item => item.id === settings.provider))
    const provider = providers[providerIndex]
    this.setData({
      providers, providerIndex, providerId: provider.id, providerLabel: provider.label,
      baseUrl: settings.base_url || provider.base_url || '', model: settings.model || provider.default_model || '',
      hasKey: settings.has_api_key, dirty: false, keyReentryRequired: false,
    })
  },

  onProviderChange(event) {
    const providerIndex = Number(event.detail.value)
    const provider = this.data.providers[providerIndex]
    if (!provider || provider.id === this.data.providerId) return
    const saved = this.savedSettings
    const useSaved = provider.id === saved.provider
    this.apiKeyDraft = ''
    this.setData({
      providerIndex, providerId: provider.id, providerLabel: provider.label,
      baseUrl: (useSaved && saved.base_url) || provider.base_url || '',
      model: (useSaved && saved.model) || provider.default_model || '',
      hasKey: useSaved && saved.has_api_key, keyVisible: false, dirty: true, status: '', error: '',
    }, () => this.setData({ keyVisible: true }))
  },

  onModelInput(event) {
    this.setData({ model: event.detail.value, dirty: true, error: '', status: '' })
  },

  onEndpointInput(event) {
    const baseUrl = event.detail.value
    const hasKey = this.savedSettings.has_api_key && this.savedSettings.provider === this.data.providerId
      && baseUrl.trim() === this.savedSettings.base_url
    this.setData({ baseUrl, hasKey, dirty: true, error: '', status: '' })
  },

  onKeyInput(event) {
    this.apiKeyDraft = event.detail.value
    this.setData({ dirty: true, error: '', status: '' })
  },

  async saveConfiguration(clear = false) {
    if (this.data.saving || this.data.testing || !this.data.providerId) return
    const { providerId: provider, baseUrl } = this.data
    const model = this.data.model.trim()
    const apiKey = (this.apiKeyDraft || '').trim()
    if (!model || (provider === 'custom' && !/^https:\/\/[^\s/]+/i.test(baseUrl.trim()))) {
      this.setData({ error: '请填写模型名称。自定义端点必须使用 HTTPS。' })
      return
    }
    if (!clear && !apiKey && this.data.keyReentryRequired) {
      this.setData({ error: '请重新输入 API 密钥后再保存。' })
      return
    }
    if (!clear && !apiKey && !this.data.hasKey && this.savedSettings.has_api_key) {
      this.setData({ error: '更换服务商或端点时，请填入新密钥。' })
      return
    }

    const data = { provider, model }
    if (provider === 'custom') data.base_url = baseUrl.trim()
    if (apiKey && !clear) data.api_key = apiKey
    if (clear) data.clear_api_key = true

    this.apiKeyDraft = ''
    // 等遮盖输入框移除后再请求，确保重新显示的是空输入框。
    await new Promise(rendered => this.setData({ saving: true, status: '', error: '' }, rendered))
    try {
      const settings = await saveSettings(data)
      this.applySettings(settings)
      this.setData({ status: clear ? '已移除密钥' : '设置已保存' })
    } catch (error) {
      const keyReentryRequired = Boolean(data.api_key)
      this.setData({
        keyReentryRequired,
        error: keyReentryRequired ? `${error.message} 请重新输入 API 密钥后再保存。` : error.message,
      })
    } finally {
      this.setData({ saving: false })
    }
  },

  onSave() {
    return this.saveConfiguration()
  },

  confirmClearKey() {
    if (this.data.dirty || this.data.saving || this.data.testing) return
    wx.showModal({
      title: '移除密钥', content: '移除后需要重新输入 API 密钥才能使用问答。',
      confirmText: '移除', confirmColor: '#9b3f2e',
      success: ({ confirm }) => { if (confirm) this.saveConfiguration(true) },
    })
  },

  async onTest() {
    if (this.data.testing || this.data.saving || this.data.dirty || !this.data.hasKey) return
    this.setData({ testing: true, error: '', status: '' })
    try {
      const result = await testModel()
      if (!result.ok) throw new Error('模型连接未通过，请检查设置。')
      this.setData({ status: '连接成功，模型可以使用' })
    } catch (error) {
      this.setData({ error: error.message })
    } finally {
      this.setData({ testing: false })
    }
  },
})
