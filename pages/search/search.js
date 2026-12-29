const store = require('../../utils/store');
const format = require('../../utils/format');
const searchUtil = require('../../utils/search');

Page({
  data: {
    /* 菜品搜索：先列有命中的食堂，点进去再挑菜 */
    focus: true,
    /* 自定义导航栏：状态栏高度(px)与结果区顶部偏移(px) */
    statusBarHeight: 20,
    bodyTop: 76,
    kw: '',
    searchStep: 'halls',
    searchHalls: [],
    selHallName: '',
    results: [],
    total: 0
  },

  SEARCH_PAGE: 40,

  onLoad() {
    let wi = null;
    try { wi = wx.getWindowInfo ? wx.getWindowInfo() : null; } catch (e) { wi = null; }
    if (!wi) { try { wi = wx.getSystemInfoSync(); } catch (e2) { wi = null; } }
    const sbh = wi && wi.statusBarHeight ? wi.statusBarHeight : 20;
    const ww = wi && wi.windowWidth ? wi.windowWidth : 375;
    /* 结果区 top = 状态栏 + 搜索条(20rpx边距 + 76rpx高 + 16rpx间隙) = 112rpx，与首页覆盖层一致 */
    this.setData({
      statusBarHeight: sbh,
      bodyTop: sbh + Math.round((112 * ww) / 750)
    });
  },

  onUnload() {
    if (this._searchTimer) {
      clearTimeout(this._searchTimer);
      this._searchTimer = null;
    }
  },

  onSearch(e) {
    const kw = (e.detail.value || '').trim();
    this.setData({ kw });
    if (this._searchTimer) clearTimeout(this._searchTimer);
    if (!kw) {
      this._allResults = [];
      this._hallResults = [];
      this.setData({ searchStep: 'halls', searchHalls: [], selHallName: '', results: [], total: 0 });
      return;
    }
    this._searchTimer = setTimeout(() => this.doSearch(kw), 150);
  },

  doSearch(kw) {
    const found = searchUtil.searchDishes(store.load(), kw, format.yuan);
    this._allResults = found.results;
    this._hallResults = [];
    this.setData({
      searchStep: 'halls',
      searchHalls: found.searchHalls,
      selHallName: '',
      results: [],
      total: found.results.length
    });
  },

  goBack() {
    wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/halls/halls' }) });
  },

  tapSearchHall(e) {
    const hallId = Number(e.currentTarget.dataset.hallId) || 0;
    const hall = this.data.searchHalls.find((h) => h.hallId === hallId);
    if (!hall) return;
    this._hallResults = (this._allResults || []).filter((x) => x.hallId === hallId);
    this.setData({
      searchStep: 'dishes',
      selHallName: hall.hallName,
      total: this._hallResults.length,
      results: this._hallResults.slice(0, this.SEARCH_PAGE)
    });
  },

  backToSearchHalls() {
    this._hallResults = [];
    this.setData({ searchStep: 'halls', selHallName: '', results: [], total: (this._allResults || []).length });
  },

  loadMoreResults() {
    if (this.data.searchStep !== 'dishes') return;
    const all = this._hallResults || [];
    if (this.data.results.length >= all.length) return;
    this.setData({ results: all.slice(0, this.data.results.length + this.SEARCH_PAGE) });
  },

  clearSearch() {
    if (this._searchTimer) {
      clearTimeout(this._searchTimer);
      this._searchTimer = null;
    }
    this._allResults = [];
    this._hallResults = [];
    this.setData({ kw: '', searchStep: 'halls', searchHalls: [], selHallName: '', results: [], total: 0 });
  },

  openResult(e) {
    const { shopId, shopName, dishId } = e.currentTarget.dataset;
    wx.navigateTo({
      url: '/pages/shop/shop?shopId=' + shopId + '&name=' + encodeURIComponent(shopName) +
        '&floor=0&dish=' + (dishId || 0) + '&hl=1'
    });
  }
});
