const store = require('../../utils/store');
const format = require('../../utils/format');
const searchUtil = require('../../utils/search');
const filters = require('../../utils/filters');
const prefsUtil = require('../../utils/prefs');
const highlight = require('../../utils/highlight');
const recentUtil = require('../../utils/recent');
const windowing = require('../../utils/windowing');
const layout = require('../../utils/layout');
const likes = require('../../utils/likes');

Page({
  data: {
    focus: true,
    statusBarHeight: 20,
    navBarHeight: 44,
    navPadRight: 96,
    bodyTop: 76,
    noGlass: false,
    layoutBp: 'phone',
    searchGrid: false,
    windowWidth: 375,
    kw: '',
    searchStep: 'halls',
    searchHalls: [],
    selHallName: '',
    results: [],
    chunks: [],
    windowed: false,
    total: 0,
    hasMore: false,
    searching: false,
    loadingMore: false,
    priceBand: '',
    tag: '',
    filterOn: false,
    recentSearches: [],
    campusPills: recentUtil.CAMPUS_PILLS,
    scrolled: false
  },

  SEARCH_PAGE: 40,
  SEARCH_DELAY: 150,

  applyLayout() {
    const metrics = layout.getNavMetrics();
    const layoutData = layout.pageLayoutData();
    const ww = metrics.windowWidth;
    /* 与 search.wxss 对应：宽屏是 6 + 搜索框 + 8 + 32 + 6 的固定 px，窄屏按 rpx 折算 */
    const chrome = ww >= 600
      ? metrics.navBarHeight + 52
      : Math.max(metrics.navBarHeight, Math.round((76 * ww) / 750)) + Math.round((108 * ww) / 750);
    this.setData(Object.assign({}, layoutData, {
      statusBarHeight: metrics.statusBarHeight,
      navBarHeight: metrics.navBarHeight,
      navPadRight: metrics.capsuleRightPad,
      bodyTop: metrics.statusBarHeight + chrome
    }));
    if (this.data.chunks.length) this.setData({ chunks: this.sizeChunks(this.data.chunks) });
  },

  onLoad(query) {
    this.applyLayout();
    this._layoutOff = layout.onWindowResize(() => this.applyLayout());
    const priceBand = query && query.price ? query.price : '';
    const tag = query && query.tag ? query.tag : '';
    this.setData({
      priceBand,
      tag,
      filterOn: !!(priceBand || tag),
      focus: !(priceBand || tag),
      recentSearches: store.getPrefs().recentSearches || []
    });
    if (priceBand || tag) this.doSearch('');
    this.loadVotes();
  },

  /* 「性价比高」要排除踩多于赞的菜；计数到得晚时，只在还停留在食堂列表时重算 */
  loadVotes() {
    likes.all().then((votes) => {
      this._votes = votes;
      if (this.data.tag === 'value' && this.data.searchStep === 'halls' && !this.data.searching) this.doSearch(this.data.kw);
    });
  },

  onShow() {
    this.applyLayout();
    this.setData({ recentSearches: store.getPrefs().recentSearches || [] });
    if (this.data.kw || this.data.filterOn) this.decorateResults();
  },

  onUnload() {
    if (this._searchTimer) {
      clearTimeout(this._searchTimer);
      this._searchTimer = null;
    }
    if (this._layoutOff) {
      this._layoutOff();
      this._layoutOff = null;
    }
    this.disconnectWindow();
  },

  onSearch(e) {
    const kw = (e.detail.value || '').trim();
    if (kw !== this.data.kw) this.setData({ kw });
    if (this._searchTimer) clearTimeout(this._searchTimer);
    if (!kw && !this.data.filterOn) {
      this.bumpSearchGen();
      this._allResults = [];
      this._hallResults = [];
      this.disconnectWindow();
      this.setData({
        searchStep: 'halls', searchHalls: [], selHallName: '', results: [], chunks: [],
        windowed: false, total: 0, hasMore: false, searching: false, loadingMore: false
      });
      return;
    }
    this.bumpSearchGen();
    this.setData({ searching: true, loadingMore: false });
    this._searchTimer = setTimeout(() => this.doSearch(kw), this.SEARCH_DELAY);
  },

  /* 只在确认搜索、点进结果或点历史词时记录，避免把打字途中的半截词存进最近搜索 */
  onConfirm(e) {
    const kw = ((e.detail && e.detail.value) || '').trim();
    if (!kw) return;
    if (this._searchTimer) {
      clearTimeout(this._searchTimer);
      this._searchTimer = null;
    }
    this.setData({ kw });
    this.doSearch(kw);
    this.rememberSearch(kw);
  },

  currentFilters() {
    return { priceBand: this.data.priceBand, tag: this.data.tag };
  },

  decorateItem(item, prefs) {
    const p = prefs || store.getPrefs();
    const kw = this.data.kw;
    return Object.assign({}, item, {
      mark: prefsUtil.markOf(p, 'dishes', item.dishId),
      note: prefsUtil.noteOf(p, 'dishes', item.dishId),
      nameSegs: highlight.splitHighlight(item.name, kw),
      shopSegs: highlight.splitHighlight(item.shopName, kw),
      price: format.priceParts(item.priceText)
    });
  },

  decorateList(list) {
    const prefs = store.getPrefs();
    return (list || []).map((item) => this.decorateItem(item, prefs));
  },

  decorateResults() {
    if (this._allResults) this._allResults = this.decorateList(this._allResults);
    if (this._hallResults) this._hallResults = this.decorateList(this._hallResults);
    if (this.data.results && this.data.results.length) {
      const results = this.decorateList(this.data.results);
      this.applyRendered(results, this.data.hasMore);
    }
  },

  rememberSearch(kw) {
    const q = String(kw || '').trim();
    if (!q) return;
    const prefs = store.getPrefs();
    prefs.recentSearches = recentUtil.pushRecent(prefs.recentSearches, q);
    store.savePrefs(prefs);
    this.setData({ recentSearches: prefs.recentSearches });
  },

  bumpSearchGen() {
    this._searchGen = (this._searchGen || 0) + 1;
  },

  doSearch(kw) {
    this.bumpSearchGen();
    store.ensureSearchIndex();
    const d = store.load();
    const found = searchUtil.searchDishes(d, kw || '', format.yuan);
    const idx = store.getIndex();
    const filtered = filters.filterSearchRows(
      found.results.map((item) => Object.assign({}, item, { dish: idx.dishById[item.dishId] })),
      idx.shopById,
      this.currentFilters(),
      this._votes
    ).map((item) => {
      const next = Object.assign({}, item);
      delete next.dish;
      return next;
    });
    const hallAgg = {};
    filtered.forEach((x) => {
      if (!hallAgg[x.hallId]) hallAgg[x.hallId] = { hallId: x.hallId, hallName: x.hallName || '未知食堂', count: 0, shops: {} };
      hallAgg[x.hallId].count += 1;
      hallAgg[x.hallId].shops[x.shopId] = true;
    });
    const searchHalls = Object.keys(hallAgg).map((k) => {
      const h = hallAgg[k];
      return {
        hallId: h.hallId,
        hallName: h.hallName,
        count: h.count,
        shopCount: Object.keys(h.shops).length,
        id: h.hallId,
        name: h.hallName,
        description: Object.keys(h.shops).length + ' 家店铺有你想吃的',
        dishCount: h.count,
        image: ''
      };
    });
    this._allResults = this.decorateList(filtered);
    this._hallResults = [];
    this.disconnectWindow();
    this.setData({
      searchStep: 'halls',
      searchHalls,
      selHallName: '',
      results: [],
      chunks: [],
      windowed: false,
      total: filtered.length,
      hasMore: false,
      searching: false,
      loadingMore: false
    });
  },

  setPriceBand(e) {
    const band = e.currentTarget.dataset.band || '';
    const next = this.data.priceBand === band ? '' : band;
    this.setData({ priceBand: next, filterOn: !!(next || this.data.tag), loadingMore: false });
    this.doSearch(this.data.kw);
  },

  setTag(e) {
    const tag = e.currentTarget.dataset.tag || '';
    const next = this.data.tag === tag ? '' : tag;
    this.setData({ tag: next, filterOn: !!(this.data.priceBand || next), loadingMore: false });
    this.doSearch(this.data.kw);
  },

  goBack() {
    wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/halls/halls' }) });
  },

  tapSearchHall(e) {
    const hallId = Number((e.detail && (e.detail.hallId || e.detail.id)) || e.currentTarget.dataset.hallId) || 0;
    const hall = this.data.searchHalls.find((h) => h.hallId === hallId);
    if (!hall) return;
    this.bumpSearchGen();
    this.rememberSearch(this.data.kw);
    this._hallResults = (this._allResults || []).filter((x) => x.hallId === hallId);
    const first = this._hallResults.slice(0, this.SEARCH_PAGE);
    this.setData({
      searchStep: 'dishes',
      selHallName: hall.hallName,
      total: this._hallResults.length,
      loadingMore: false
    });
    this.applyRendered(first, first.length < this._hallResults.length);
  },

  backToSearchHalls() {
    this.bumpSearchGen();
    this._hallResults = [];
    this.disconnectWindow();
    this.setData({
      searchStep: 'halls',
      selHallName: '',
      results: [],
      chunks: [],
      windowed: false,
      total: (this._allResults || []).length,
      hasMore: false,
      loadingMore: false
    });
  },

  sizeChunks(chunks) {
    return chunks.map((c) => Object.assign({}, c, {
      height: windowing.placeholderHeight(c.count, this.data.windowWidth)
    }));
  },

  applyRendered(results, hasMore) {
    const windowed = windowing.shouldWindow(results.length);
    const chunks = windowed
      ? this.sizeChunks(windowing.carryVisibility(windowing.chunkList(results, windowing.CHUNK_SIZE), this.data.chunks))
      : [];
    this.setData({ results, hasMore, windowed, chunks, loadingMore: false }, () => {
      if (windowed) this.bindWindow();
      else this.disconnectWindow();
    });
  },

  bindWindow() {
    this.disconnectWindow();
    if (!wx.createIntersectionObserver) return;
    /* 观察整段而不是段首：一段有几屏高，看到中间时段首早已滚出屏幕。段很高，阈值要足够小 */
    const ob = wx.createIntersectionObserver(this, { observeAll: true, thresholds: [0, 0.001, 0.01] });
    ob.relativeTo('.search-body', { top: 300, bottom: 300 }).observe('.chunk', (res) => {
      if (!res) return;
      const idx = Number(res.dataset && res.dataset.index);
      if (!isFinite(idx)) return;
      this._visibleChunks = this._visibleChunks || {};
      if (res.intersectionRatio > 0) this._visibleChunks[idx] = true;
      else delete this._visibleChunks[idx];
      const visible = Object.keys(this._visibleChunks).map((k) => Number(k));
      const patch = {};
      windowing.applyVisibility(this.data.chunks, visible).forEach((c, i) => {
        if (c.visible !== this.data.chunks[i].visible) patch['chunks[' + i + '].visible'] = c.visible;
      });
      if (Object.keys(patch).length) this.setData(patch);
    });
    this._windowOb = ob;
  },

  disconnectWindow() {
    if (this._windowOb) {
      this._windowOb.disconnect();
      this._windowOb = null;
    }
    this._visibleChunks = {};
  },

  loadMoreResults() {
    if (this.data.searchStep !== 'dishes') return;
    const all = this._hallResults || [];
    const start = this.data.results.length;
    if (start >= all.length) {
      if (this.data.hasMore) this.setData({ hasMore: false });
      return;
    }
    if (this.data.loadingMore) return;
    const gen = this._searchGen || 0;
    this.setData({ loadingMore: true }, () => {
      if (gen !== (this._searchGen || 0) || this.data.searchStep !== 'dishes' || this._hallResults !== all) {
        return;
      }
      const batch = all.slice(start, start + this.SEARCH_PAGE);
      const nextLen = start + batch.length;
      const hasMore = nextLen < all.length;
      const windowed = windowing.shouldWindow(nextLen);
      const patch = { hasMore, loadingMore: false, windowed };
      batch.forEach((item, i) => { patch['results[' + (start + i) + ']'] = item; });
      if (windowed) {
        const nextResults = this.data.results.concat(batch);
        const nextChunks = this.sizeChunks(windowing.carryVisibility(
          windowing.chunkList(nextResults, windowing.CHUNK_SIZE),
          this.data.chunks
        ));
        if (!this.data.windowed || !(this.data.chunks && this.data.chunks.length)) {
          patch.chunks = nextChunks;
        } else {
          const prev = this.data.chunks;
          nextChunks.forEach((c, i) => {
            const old = prev[i];
            if (!old || old.count !== c.count || old.height !== c.height) patch['chunks[' + i + ']'] = c;
          });
        }
      } else if (this.data.chunks && this.data.chunks.length) {
        patch.chunks = [];
      }
      this.setData(patch, () => {
        if (windowed) this.bindWindow();
        else this.disconnectWindow();
      });
    });
  },

  onReachBottom() {
    this.loadMoreResults();
  },

  onBodyScroll(e) {
    const top = (e.detail && e.detail.scrollTop) || 0;
    if (!this.data.scrolled && top > 16) this.setData({ scrolled: true });
    else if (this.data.scrolled && top < 8) this.setData({ scrolled: false });
  },

  clearSearch() {
    if (this._searchTimer) {
      clearTimeout(this._searchTimer);
      this._searchTimer = null;
    }
    this.bumpSearchGen();
    this._allResults = [];
    this._hallResults = [];
    this.disconnectWindow();
    this.setData({
      kw: '', searchStep: 'halls', searchHalls: [], selHallName: '', results: [], chunks: [],
      windowed: false, total: 0, hasMore: false, searching: false, loadingMore: false
    });
    if (this.data.filterOn) this.doSearch('');
  },

  clearRecent() {
    const prefs = store.getPrefs();
    prefs.recentSearches = recentUtil.clearRecent();
    store.savePrefs(prefs);
    this.setData({ recentSearches: [] });
  },

  tapRecent(e) {
    const kw = e.currentTarget.dataset.kw || '';
    this.setData({ kw, focus: false });
    this.doSearch(kw);
    this.rememberSearch(kw);
  },

  relaxFilters() {
    this.setData({ priceBand: '', tag: '', filterOn: false });
    if (this.data.kw) this.doSearch(this.data.kw);
    else this.clearSearch();
  },

  openResult(e) {
    const ds = e.currentTarget.dataset;
    wx.navigateTo({
      url: '/pages/shop/shop?shopId=' + ds.shopId + '&name=' + encodeURIComponent(ds.shopName) +
        '&floor=0&dish=' + (ds.dishId || 0) + '&hl=1'
    });
  }
});
