const store = require('../../utils/store');
const sync = require('../../utils/sync');
const imagesUtil = require('../../utils/images');
const format = require('../../utils/format');
const likes = require('../../utils/likes');
const shopImage = require('../../utils/shop-image');
const seed = require('../../data/seed.js');

/* 疑似刷赞的店铺 id（仅排行榜展示标记，不影响计数与排序） */
const SUSPECT_SHOPS = [171, 175];

let _seedShopIds = null;
function seedShopIds() {
  if (!_seedShopIds) _seedShopIds = new Set(seed.shops.map((s) => s.id));
  return _seedShopIds;
}

/* 店铺位置描述：多楼层食堂带楼层号 */
function whereOf(hallMap, shop) {
  const hall = hallMap[shop.hallId];
  const multi = hall && Array.isArray(hall.floors) && hall.floors.length >= 2;
  return hall ? (multi && shop.floor ? hall.name + ' ' + shop.floor + '楼' : hall.name) : '';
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
    /* 店铺赞踩数量：{ 店铺id: {up, down} } */
    votes: {},
    /* 排行榜弹窗 */
    rank: { show: false, list: [], mode: 'up' },
    /* 今天吃什么：step = pick 选食堂 / spinning 抽签中 / result 结果 */
    /* 问候区收起状态：列表上滑时收起、回到顶部展开 */
    compact: false,
    listTop: 0,
    rnd: { show: false, step: 'pick', poolName: '', flashName: '', result: null }
  },

  onShareAppMessage() {
    return { title: '华农食堂 · 六大食堂菜单随手查', path: '/pages/halls/halls' };
  },

  onShareTimeline() {
    return { title: '华农食堂 · 六大食堂菜单随手查' };
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 0 });
    }
    const saved = getApp().globalData.selectedHallId || 0;
    if (saved && saved !== this.data.hallId) this.setData({ hallId: saved });
    this.refresh();
    this.loadVotes();
    this.unsubscribe();
    this._unsub = getApp().subscribe(() => this.refresh());
  },

  loadVotes() {
    likes.all().then((data) => {
      const votes = {};
      Object.keys(data).forEach((k) => {
        if (k[0] !== 's' || k[1] !== ':') return;
        const id = Number(k.slice(2));
        if (!id) return;
        votes[id] = { up: data[k].up || 0, down: data[k].down || 0 };
      });
      this.setData({ votes });
    });
  },

  onHide() {
    this.unsubscribe();
    this.stopSpin();
  },
  onUnload() {
    this.unsubscribe();
    this.stopSpin();
  },

  noop() {},

  unsubscribe() {
    if (this._unsub) {
      this._unsub();
      this._unsub = null;
    }
  },

  refresh() {
    const app = getApp();
    const d = store.load();
    const halls = d.halls.slice().sort((a, b) => a.sort - b.sort);
    let hallId = this.data.hallId;
    if (!halls.some((h) => h.id === hallId)) hallId = halls.length ? halls[0].id : 0;
    const hall = halls.find((h) => h.id === hallId);
    const closedFloors = hall && Array.isArray(hall.closedFloors) ? hall.closedFloors : [];
    const floors = hall && Array.isArray(hall.floors) ? hall.floors.filter((f) => closedFloors.indexOf(f) < 0) : [];
    const showFloorBar = floors.length >= 2;
    const floorId = this.data.floorId || 0;
    const floorNote = closedFloors.length
      ? '🚧 ' + (closedFloors.length > 1 ? closedFloors.join('、') + '楼' : closedFloors[0] + '楼') + '暂未开放'
      : '';
    /* 稻香园等按 seed 数组顺序展示：先查每个店在数据包里的下标 */
    const seedOrder = {};
    seed.shops.forEach((s, i) => { seedOrder[s.id] = i; });
    const dishCount = {};
    d.dishes.forEach((x) => { dishCount[x.shopId] = (dishCount[x.shopId] || 0) + 1; });
    const shops = d.shops
      .filter((s) => s.hallId === hallId)
      .filter((s) => !showFloorBar || !floorId || (s.floor || 1) === floorId)
      .sort((a, b) => (a.floor || 1) - (b.floor || 1) ||
        (seedOrder[a.id] !== undefined ? seedOrder[a.id] : 999999) -
        (seedOrder[b.id] !== undefined ? seedOrder[b.id] : 999999))
      .map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description || '',
        imageId: s.imageId,
        floor: s.floor || 1,
        custom: !!s.custom || !seedShopIds().has(s.id),
        dishCount: dishCount[s.id] || 0,
        image: store.localImage('shops', s.id) || shopImage.get(s.name, s.description)
      }));
    app.globalData.selectedHallId = hallId;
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
      conflict: app.globalData.conflict
    });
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

  /* ----- 问候区随滚动收起/展开 ----- */

  /* 强制列表回到顶部：scroll-top 相同值不会触发滚动，用两个近似 0 的值交替 */
  resetListTop() {
    const next = this.data.listTop === 0 ? 0.1 : 0;
    this.setData({ listTop: next, compact: false });
  },

  onListScroll(e) {
    const top = e.detail.scrollTop || 0;
    this._lastListTop = top;
    /* 迟滞区间加大：>100px 收起、<60px 展开，避免临界点抖动与惯性停在中间卡住 */
    if (!this.data.compact && top > 100) {
      this.setData({ compact: true });
    } else if (this.data.compact && top < 60) {
      this.setData({ compact: false });
    }
  },

  /* 到顶必然触发（120px 余量内）：无条件展开，绝不卡住 */
  onListTop() {
    if (this.data.compact) this.setData({ compact: false });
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
    this.refresh();
  },

  /* ----- 楼层筛选 ----- */

  selectFloor(e) {
    const floor = Number(e.currentTarget.dataset.floor) || 0;
    if (floor === this.data.floorId) return;
    this.setData({ floorId: floor });
    this.resetListTop();
    this.refresh();
  },

  /* ----- 店铺 ----- */

  openShop(e) {
    const { id, name, floor } = e.currentTarget.dataset;
    const f = this.data.showFloorBar ? (Number(floor) || 1) : 0;
    wx.navigateTo({
      url: '/pages/shop/shop?shopId=' + id + '&name=' + encodeURIComponent(name) + '&floor=' + f
    });
  },

  askDelete(e) {
    const id = Number(e.currentTarget.dataset.id);
    const shop = this.data.shops.find((s) => s.id === id);
    if (shop) this.setData({ pending: shop });
  },

  cancelDelete() { this.setData({ pending: null }); },

  confirmDelete() {
    const shop = this.data.pending;
    if (!shop) return;
    sync.markLocalChange();
    store.deleteShop(shop.id);
    this.setData({ pending: null });
    this.refresh();
    sync.scheduleSync();
  },

  /* ----- 店铺排行榜（赞/踩切换） ----- */

  openRank() {
    const d = store.load();
    const hallMap = {};
    d.halls.forEach((h) => { hallMap[h.id] = h; });
    const shopMap = {};
    d.shops.forEach((s) => { shopMap[s.id] = s; });
    likes.all().then((data) => {
      const list = [];
      Object.keys(data).forEach((k) => {
        if (k[0] !== 's' || k[1] !== ':') return;
        const s = shopMap[Number(k.slice(2))];
        if (!s) return;
        list.push({
          shopId: s.id,
          name: s.name,
          up: data[k].up || 0,
          down: data[k].down || 0,
          where: whereOf(hallMap, s),
          flagged: SUSPECT_SHOPS.indexOf(s.id) >= 0
        });
      });
      this._rankList = list;
      this.setData({ rank: { show: true, mode: 'up', list: this.rankSorted('up').slice(0, 50) } });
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
    this.setData({ 'rank.show': false });
  },

  /* ----- 今天吃什么（随机决定） ----- */

  /* 能否作为随机正餐结果：排除加料、饮品、称重、串类等"非一顿饭"的菜品 */
  isRandomMain(dish) {
    if (!dish.price || dish.price < 300) return false; /* 3元以下多为加料/鸡蛋/米饭一两/串类 */
    const cat = dish.category || '';
    if (/加料|加菜|饮品|饮料|奶茶|果茶|称重|烧烤|烤串|单点|小食|糖水|包点/.test(cat)) return false;
    const text = dish.name + ' ' + (dish.description || '');
    if (/另加|元\/串|元\/两|元\/kg|元\/50|元\/根|元\/杯|元\/块/.test(text)) return false;
    /* 精确匹配饮品名，避免误伤名称带"可乐"的汉堡套餐 */
    if (/^(百事可乐|百事无糖|美年达|冰红茶|七喜|可乐)$/.test(dish.name)) return false;
    return true;
  },

  openRandom() {
    this.stopSpin();
    this._rndPool = [];
    this.setData({ rnd: { show: true, step: 'pick', poolName: '', flashName: '', result: null } });
  },

  closeRandom() {
    this.stopSpin();
    this.setData({ 'rnd.show': false });
  },

  pickRandomHall(e) {
    const hallId = Number(e.currentTarget.dataset.id) || 0;
    const d = store.load();
    const hallMap = {};
    d.halls.forEach((h) => { hallMap[h.id] = h; });
    const shops = d.shops.filter((s) => !hallId || s.hallId === hallId);
    const pool = [];
    shops.forEach((s) => {
      const hall = hallMap[s.hallId];
      const multi = hall && Array.isArray(hall.floors) && hall.floors.length >= 2;
      const where = hall
        ? (multi && s.floor ? hall.name + ' ' + s.floor + '楼' : hall.name)
        : '';
      d.dishes.forEach((dish) => {
        if (dish.shopId === s.id && this.isRandomMain(dish)) {
          pool.push({
            dishId: dish.id,
            name: dish.name,
            priceText: dish.price ? format.yuan(dish.price) : '',
            shopId: s.id,
            shopName: s.name,
            where
          });
        }
      });
    });
    if (!pool.length) {
      wx.showToast({ title: '这里还没有能随机到的菜，换个食堂吧', icon: 'none' });
      return;
    }
    const poolName = hallId === 0 ? '全部食堂' : (hallMap[hallId] ? hallMap[hallId].name : '');
    this._rndPool = pool;
    this.setData({ 'rnd.poolName': poolName });
    this.spin();
  },

  spin() {
    this.stopSpin();
    const pool = this._rndPool || [];
    if (!pool.length) return;
    this.setData({ 'rnd.step': 'spinning' });
    let n = 0;
    const total = 8;
    const tick = () => {
      n += 1;
      if (n >= total) {
        this._spinTimer = null;
        const pick = pool[Math.floor(Math.random() * pool.length)];
        this.setData({ 'rnd.step': 'result', 'rnd.result': pick });
        return;
      }
      const flash = pool[Math.floor(Math.random() * pool.length)];
      this.setData({ 'rnd.flashName': flash.name });
      this._spinTimer = setTimeout(tick, 90 + n * 25);
    };
    tick();
  },

  spinAgain() { this.spin(); },

  stopSpin() {
    if (this._spinTimer) {
      clearTimeout(this._spinTimer);
      this._spinTimer = null;
    }
  },

  goRandomShop() {
    const r = this.data.rnd.result;
    if (!r) return;
    this.setData({ 'rnd.show': false });
    wx.navigateTo({
      url: '/pages/shop/shop?shopId=' + r.shopId + '&name=' + encodeURIComponent(r.shopName) +
        '&floor=0&dish=' + (r.dishId || 0) + '&hl=1'
    });
  },

  /* ----- 添加店铺功能已移除 ----- */
});
