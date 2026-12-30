const store = require('../../utils/store');
const sync = require('../../utils/sync');
const imagesUtil = require('../../utils/images');
const format = require('../../utils/format');
const likes = require('../../utils/likes');
const shopImage = require('../../utils/shop-image');
const motion = require('../../utils/motion');
const filters = require('../../utils/filters');
const prefsUtil = require('../../utils/prefs');
const share = require('../../utils/share');
const layout = require('../../utils/layout');

/* 疑似刷赞的店铺 id（仅排行榜展示标记，不影响计数与排序） */
const SUSPECT_SHOPS = [171, 175];

let _menuOrder = null;
let _menuOrderRev = -1;
function menuOrder() {
  const rev = store.revision();
  if (!_menuOrder || _menuOrderRev !== rev) {
    _menuOrder = {};
    store.load().shops.forEach((s, i) => {
      if (!s.custom) _menuOrder[s.id] = i;
    });
    _menuOrderRev = rev;
  }
  return _menuOrder;
}

/* 店铺位置描述：多楼层食堂带楼层号 */
function whereOf(hallMap, shop) {
  const hall = hallMap[shop.hallId];
  const multi = hall && Array.isArray(hall.floors) && hall.floors.length >= 2;
  return hall ? (multi && shop.floor ? hall.name + ' ' + shop.floor + '楼' : hall.name) : '';
}

function votesEqual(a, b) {
  const ak = Object.keys(a || {});
  const bk = Object.keys(b || {});
  if (ak.length !== bk.length) return false;
  for (let i = 0; i < ak.length; i++) {
    const k = ak[i];
    const x = a[k] || {};
    const y = b[k] || {};
    if ((x.up || 0) !== (y.up || 0) || (x.down || 0) !== (y.down || 0)) return false;
  }
  return true;
}

Page({
  data: {
    halls: [],
    hallId: 0,
    hallName: '',
    floors: [],
    closedFloors: [],
    floorNote: '',
    showFloorBar: false,
    floorId: 0,
    shops: [],
    status: '仅保存在本机',
    conflict: false,
    pending: null,
    pendingLeaving: false,
    /* 店铺赞踩数量：{ 店铺id: {up, down} } */
    votes: {},
    /* 排行榜弹窗 */
    rank: { show: false, leaving: false, list: [], mode: 'up' },
    /* 今天吃什么：step = pick 选食堂 / spinning 抽签中 / result 结果 */
    /* 问候区收起状态：列表上滑时收起、回到顶部展开 */
    compact: false,
    scrolled: false,
    listTop: 0,
    rnd: { show: false, leaving: false, step: 'pick', poolName: '', flashName: '', result: null },
    rndPrefs: prefsUtil.defaultPrefs().random,
    rndFiltersOpen: false,
    rndEmpty: false,
    noGlass: false,
    layoutWide: false,
    layoutBp: 'phone'
  },

  applyLayout() {
    this.setData(layout.pageLayoutData());
  },

  onShareAppMessage(res) {
    const r = this.data.rnd && this.data.rnd.result;
    if (res && res.from === 'button' && r) {
      const shop = store.shopById(r.shopId);
      const path = share.shopSharePath(r.shopId, r.dishId, shop);
      return {
        title: path === share.HALLS_PATH
          ? share.localShopShareTitle()
          : share.mealShareTitle({
            hallName: r.hallName,
            floor: r.floor,
            shopName: r.shopName,
            dishName: r.name,
            priceText: r.priceText
          }),
        path
      };
    }
    return { title: '华农食堂 · 六大食堂菜单随手查', path: '/pages/halls/halls' };
  },

  onShareTimeline() {
    return { title: '华农食堂 · 六大食堂菜单随手查' };
  },

  onLoad() {
    this.applyLayout();
    this._layoutOff = layout.onWindowResize(() => this.applyLayout());
  },

  onShow() {
    this.applyLayout();
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      const bar = this.getTabBar();
      if (bar.data.selected !== 0) bar.setData({ selected: 0 });
    }
    const saved = getApp().globalData.selectedHallId || 0;
    if (saved && saved !== this.data.hallId) this.setData({ hallId: saved });
    this.refresh();
    this.loadVotes();
    if (typeof this.getTabBar === 'function' && this.getTabBar() && this.getTabBar().syncCart) {
      this.getTabBar().syncCart();
    }
    this.unsubscribe();
    this._unsub = getApp().subscribe(() => this.refresh(true));
  },

  loadVotes() {
    const rev = likes.revision();
    if (this._likesRev === rev && this._votesReady) return;
    likes.all().then((data) => {
      const votes = {};
      Object.keys(data).forEach((k) => {
        if (k[0] !== 's' || k[1] !== ':') return;
        const id = Number(k.slice(2));
        if (!id) return;
        votes[id] = { up: data[k].up || 0, down: data[k].down || 0 };
      });
      this._likesRev = likes.revision();
      this._votesReady = true;
      if (!votesEqual(this.data.votes, votes)) this.setData({ votes });
    });
  },

  onHide() {
    this.unsubscribe();
    this.stopSpin();
    if (this.data.rnd.step === 'spinning') this.setData({ 'rnd.step': 'pick' });
    motion.finishExit(this, '_rankExitTimer');
    motion.finishExit(this, '_rndExitTimer');
    motion.finishExit(this, '_pendingExitTimer');
  },
  onUnload() {
    this.unsubscribe();
    if (this._layoutOff) {
      this._layoutOff();
      this._layoutOff = null;
    }
    this.stopSpin();
    motion.clearTimer(this, '_rankExitTimer');
    motion.clearTimer(this, '_rndExitTimer');
    motion.clearTimer(this, '_pendingExitTimer');
  },

  noop() {},

  unsubscribe() {
    if (this._unsub) {
      this._unsub();
      this._unsub = null;
    }
  },

  refresh(force) {
    const app = getApp();
    const rev = store.revision();
    const hallIdNow = this.data.hallId;
    const floorIdNow = this.data.floorId || 0;
    if (!force && this._ready && this._storeRev === rev &&
        this._shownHall === hallIdNow && this._shownFloor === floorIdNow &&
        this.data.status === app.globalData.status &&
        this.data.conflict === app.globalData.conflict) {
      return;
    }
    const d = store.load();
    const halls = d.halls.slice().sort((a, b) => a.sort - b.sort).map((h) => ({ id: h.id, name: h.name }));
    let hallId = this.data.hallId;
    if (!d.halls.some((h) => h.id === hallId)) hallId = d.halls.length ? halls[0].id : 0;
    const hall = store.hallById(hallId);
    const closedFloors = hall && Array.isArray(hall.closedFloors) ? hall.closedFloors : [];
    const floors = hall && Array.isArray(hall.floors) ? hall.floors.filter((f) => closedFloors.indexOf(f) < 0) : [];
    const showFloorBar = floors.length >= 2;
    const floorId = this.data.floorId || 0;
    const floorNote = closedFloors.length
      ? '🚧 ' + (closedFloors.length > 1 ? closedFloors.join('、') + '楼' : closedFloors[0] + '楼') + '暂未开放'
      : '';
    const order = menuOrder();
    const shops = store.shopsOfHall(hallId)
      .filter((s) => !showFloorBar || !floorId || (s.floor || 1) === floorId)
      .sort((a, b) => (a.floor || 1) - (b.floor || 1) ||
        (order[a.id] !== undefined ? order[a.id] : 999999) -
        (order[b.id] !== undefined ? order[b.id] : 999999))
      .map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description || '',
        imageId: s.imageId,
        floor: s.floor || 1,
        custom: !!s.custom,
        dishCount: store.dishCountOfShop(s.id),
        image: store.localImage('shops', s.id) || shopImage.get(s.name, s.description)
      }));
    app.globalData.selectedHallId = hallId;
    this._storeRev = store.revision();
    this._shownHall = hallId;
    this._shownFloor = floorId;
    this._ready = true;
    this.setData({
      halls,
      hallId,
      hallName: hall ? hall.name : '',
      floors,
      closedFloors,
      floorNote,
      showFloorBar,
      floorId,
      shops,
      status: app.globalData.status,
      conflict: app.globalData.conflict,
      noGlass: !!app.globalData.noGlass
    });
    const bar = typeof this.getTabBar === 'function' ? this.getTabBar() : null;
    if (bar && bar.syncGlass) bar.syncGlass();
    shops.forEach((s, i) => {
      if (s.imageId && !store.localImage('shops', s.id)) {
        imagesUtil.resolve('shops', { id: s.id, imageId: s.imageId }).then((p) => {
          if (p) this.setData({ ['shops[' + i + '].image']: p });
        });
      }
    });
  },

  /* ----- 菜品搜索：跳转独立搜索页 ----- */

  goSearch() {
    wx.navigateTo({ url: '/pages/search/search' });
  },

  goQuickFilter(e) {
    const price = e.currentTarget.dataset.price || '';
    const tag = e.currentTarget.dataset.tag || '';
    wx.navigateTo({ url: '/pages/search/search?price=' + price + '&tag=' + tag });
  },

  /* ----- 问候区随滚动收起/展开 ----- */

  /* 强制列表回到顶部：scroll-top 相同值不会触发滚动，用两个近似 0 的值交替 */
  resetListTop() {
    const next = this.data.listTop === 0 ? 0.1 : 0;
    this.setData({ listTop: next, compact: false, scrolled: false });
  },

  onListScroll(e) {
    const top = e.detail.scrollTop || 0;
    this._lastListTop = top;
    /* 迟滞区间加大：>100px 收起、<60px 展开，避免临界点抖动与惯性停在中间卡住 */
    if (!this.data.compact && top > 100) {
      this.setData({ compact: true, scrolled: true });
    } else if (this.data.compact && top < 60) {
      this.setData({ compact: false, scrolled: false });
    } else if (!this.data.scrolled && top > 24) {
      this.setData({ scrolled: true });
    } else if (this.data.scrolled && top < 12) {
      this.setData({ scrolled: false });
    }
  },

  /* 到顶必然触发（120px 余量内）：无条件展开，绝不卡住 */
  onListTop() {
    if (this.data.compact || this.data.scrolled) this.setData({ compact: false, scrolled: false });
  },

  /* 兜底：手指松开时若已接近顶部，直接展开（防止惯性停在 10~60px 之间再也不触发 scroll 事件） */
  onListTouchEnd() {
    if (!this.data.compact) return;
    const q = wx.createSelectorQuery();
    q.select('.main-list').fields({ scrollOffset: true });
    q.exec((res) => {
      const top = (res && res[0] && res[0].scrollTop) || 0;
      if (top < 60) this.setData({ compact: false });
    });
  },

  /* ----- 食堂侧栏 ----- */

  selectHall(e) {
    const id = Number(e.currentTarget.dataset.id);
    if (id === this.data.hallId) return;
    this.setData({ hallId: id, floorId: 0 });
    this.resetListTop();
    this.refresh(true);
  },

  /* ----- 楼层筛选 ----- */

  selectFloor(e) {
    const floor = Number(e.currentTarget.dataset.floor) || 0;
    if (floor === this.data.floorId) return;
    this.setData({ floorId: floor });
    this.resetListTop();
    this.refresh(true);
  },

  /* ----- 店铺 ----- */

  openShop(e) {
    const detail = (e.detail && e.detail.id) ? e.detail : (e.currentTarget && e.currentTarget.dataset) || {};
    const id = detail.id;
    const name = detail.name;
    const floor = detail.floor;
    const f = this.data.showFloorBar ? (Number(floor) || 1) : 0;
    wx.navigateTo({
      url: '/pages/shop/shop?shopId=' + id + '&name=' + encodeURIComponent(name) + '&floor=' + f
    });
  },

  askDelete(e) {
    const id = Number((e.detail && e.detail.id) || (e.currentTarget && e.currentTarget.dataset.id));
    const shop = this.data.shops.find((s) => s.id === id);
    if (shop) this.setData({ pending: { id: shop.id, name: shop.name }, pendingLeaving: false });
  },

  cancelDelete() {
    if (!this.data.pending || this.data.pendingLeaving) return;
    motion.playExit(this, 'pendingLeaving', '_pendingExitTimer', () => {
      this.setData({ pending: null, pendingLeaving: false });
    });
  },

  confirmDelete() {
    const shop = this.data.pending;
    if (!shop) return;
    const live = store.shopById(shop.id);
    if (!live || !live.custom) {
      this.setData({ pending: null, pendingLeaving: false });
      return;
    }
    sync.markLocalChange();
    store.deleteShop(shop.id);
    this.setData({ pending: null, pendingLeaving: false });
    this.refresh(true);
    sync.scheduleSync();
  },

  /* ----- 店铺排行榜（赞/踩切换） ----- */

  openRank() {
    const idx = store.getIndex();
    likes.all().then((data) => {
      const list = [];
      Object.keys(data).forEach((k) => {
        if (k[0] !== 's' || k[1] !== ':') return;
        const s = idx.shopById[Number(k.slice(2))];
        if (!s) return;
        list.push({
          shopId: s.id,
          name: s.name,
          up: data[k].up || 0,
          down: data[k].down || 0,
          where: whereOf(idx.hallById, s),
          flagged: SUSPECT_SHOPS.indexOf(s.id) >= 0
        });
      });
      this._rankList = list;
      this.setData({ rank: { show: true, leaving: false, mode: 'up', list: this.rankSorted('up').slice(0, 50) } });
    }).catch(() => {
      wx.showToast({ title: '加载失败，稍后再试', icon: 'none' });
    });
  },

  rankSorted(mode) {
    const list = (this._rankList || []).slice();
    if (mode === 'down') {
      list.sort((a, b) => b.down - a.down || a.up - b.up || (a.name < b.name ? -1 : 1));
    } else {
      list.sort((a, b) => b.up - a.up || a.down - b.down || (a.name < b.name ? -1 : 1));
    }
    list.forEach((x, i) => { x.no = i + 1; });
    return list;
  },

  setRankMode(e) {
    const mode = e.currentTarget.dataset.mode === 'down' ? 'down' : 'up';
    if (mode === this.data.rank.mode) return;
    this.setData({ 'rank.mode': mode, 'rank.list': this.rankSorted(mode).slice(0, 50) });
  },

  closeRank() {
    if (!this.data.rank.show || this.data.rank.leaving) return;
    motion.playExit(this, 'rank.leaving', '_rankExitTimer', () => {
      this.setData({ 'rank.show': false, 'rank.leaving': false });
    });
  },

  /* ----- 今天吃什么（随机决定） ----- */

  openRandom() {
    this.stopSpin();
    this._rndPool = [];
    const prefs = store.getPrefs();
    motion.hapticLight();
    this.setData({
      rnd: { show: true, leaving: false, step: 'pick', poolName: '', flashName: '', result: null },
      rndPrefs: prefs.random,
      rndFiltersOpen: false,
      rndEmpty: false
    });
  },

  toggleRndFilters() {
    this.setData({ rndFiltersOpen: !this.data.rndFiltersOpen });
  },

  persistRnd(nextRandom) {
    const prefs = store.getPrefs();
    prefs.random = nextRandom;
    store.savePrefs(prefs);
    this.setData({ rndPrefs: store.getPrefs().random, rndEmpty: false });
  },

  setRndBudget(e) {
    const cap = Number(e.currentTarget.dataset.cap) || 0;
    const next = Object.assign({}, this.data.rndPrefs, { budgetCap: cap });
    this.persistRnd(next);
  },

  toggleRndFlag(e) {
    const key = e.currentTarget.dataset.key;
    if (!key) return;
    const next = Object.assign({}, this.data.rndPrefs);
    next[key] = !next[key];
    this.persistRnd(next);
  },

  relaxRnd() {
    const prefs = prefsUtil.relaxRandom(store.getPrefs());
    store.savePrefs(prefs);
    this.setData({ rndPrefs: prefs.random, rndEmpty: false });
  },

  closeRandom() {
    if (!this.data.rnd.show || this.data.rnd.leaving) return;
    this.stopSpin();
    motion.playExit(this, 'rnd.leaving', '_rndExitTimer', () => {
      this.setData({ 'rnd.show': false, 'rnd.leaving': false });
    });
  },

  pickRandomHall(e) {
    if (this.data.rnd.step === 'spinning' || this._spinTimer) return;
    const hallId = Number(e.currentTarget.dataset.id) || 0;
    const idx = store.getIndex();
    const pool = filters.buildRandomPool(store.load(), store.getPrefs(), {
      hallId,
      logs: store.loadEatLogs(),
      now: new Date()
    }).map((item) => Object.assign({}, item, {
      priceText: item.price ? format.yuan(item.price) : ''
    }));
    if (!pool.length) {
      this.setData({ rndEmpty: true });
      return;
    }
    const poolName = hallId === 0 ? '全部食堂' : (idx.hallById[hallId] ? idx.hallById[hallId].name : '');
    this._rndPool = pool;
    this.setData({ 'rnd.poolName': poolName, rndEmpty: false });
    this.spin();
  },

  spin() {
    this.stopSpin();
    const pool = this._rndPool || [];
    if (!pool.length) return;
    this.setData({ 'rnd.step': 'spinning' });
    const gaps = [45, 65, 95, 140, 210];
    let n = 0;
    const tick = () => {
      n += 1;
      if (n > gaps.length) {
        this._spinTimer = null;
        const pick = pool[Math.floor(Math.random() * pool.length)];
        this.setData({ 'rnd.step': 'result', 'rnd.result': pick });
        motion.hapticMedium();
        return;
      }
      const flash = pool[Math.floor(Math.random() * pool.length)];
      this.setData({ 'rnd.flashName': flash.name });
      this._spinTimer = setTimeout(tick, gaps[n - 1]);
    };
    tick();
  },

  spinAgain() {
    if (this.data.rnd.step === 'spinning' || this._spinTimer) return;
    this.spin();
  },

  stopSpin() {
    if (this._spinTimer) {
      clearTimeout(this._spinTimer);
      this._spinTimer = null;
    }
  },

  goRandomShop() {
    const r = this.data.rnd.result;
    if (!r) return;
    this.setData({ 'rnd.show': false, 'rnd.leaving': false });
    wx.navigateTo({
      url: '/pages/shop/shop?shopId=' + r.shopId + '&name=' + encodeURIComponent(r.shopName) +
        '&floor=0&dish=' + (r.dishId || 0) + '&hl=1'
    });
  },

  /* ----- 添加店铺功能已移除 ----- */
});
