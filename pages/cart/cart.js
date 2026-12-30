const store = require('../../utils/store');
const sync = require('../../utils/sync');
const format = require('../../utils/format');
const motion = require('../../utils/motion');
const share = require('../../utils/share');
const layout = require('../../utils/layout');

Page({
  data: {
    groups: [],
    count: 0,
    doneCount: 0,
    todoText: '',
    swipeSeq: 0,
    swipeState: { seq: 0, keys: [] },
    cartSplit: false,
    layoutBp: 'phone',
    windowWidth: 375
  },

  applyLayout() {
    const data = layout.pageLayoutData();
    this.setData({
      cartSplit: data.cartSplit,
      layoutBp: data.layoutBp,
      windowWidth: data.windowWidth
    });
  },

  onShareAppMessage() {
    const cart = store.load().cart || [];
    const first = cart[0];
    const shop = first ? store.shopById(first.shopId) : null;
    let info = null;
    if (first) {
      const hall = shop ? store.hallById(shop.hallId) : null;
      info = {
        hallName: hall ? hall.name : '',
        floor: shop ? shop.floor : 0,
        shopName: first.shopName,
        dishName: first.dishName,
        priceCents: first.price
      };
    }
    const path = first ? share.shopSharePath(first.shopId, first.dishId, shop) : '/pages/cart/cart';
    return {
      title: path === share.HALLS_PATH ? share.localShopShareTitle() : share.cartShareTitle(cart.length, info),
      path
    };
  },

  onLoad() {
    this.applyLayout();
    this._layoutOff = layout.onWindowResize(() => this.applyLayout());
  },

  onShow() {
    this.applyLayout();
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      const bar = this.getTabBar();
      if (bar.data.selected !== 1) bar.setData({ selected: 1 });
    }
    this.refresh();
    this.unsubscribe();
    this._unsub = getApp().subscribe(() => this.refresh(true));
    this.syncBadge();
  },

  onHide() { this.unsubscribe(); },
  onUnload() {
    this.unsubscribe();
    if (this._layoutOff) {
      this._layoutOff();
      this._layoutOff = null;
    }
  },

  unsubscribe() {
    if (this._unsub) {
      this._unsub();
      this._unsub = null;
    }
  },

  refresh(force) {
    const rev = store.revision();
    if (!force && this._ready && this._storeRev === rev) return;
    this._storeRev = rev;
    this._ready = true;
    const d = store.load();
    const lines = d.cart.slice().sort((a, b) => a.shopId - b.shopId || a.dishId - b.dishId);
    const byShop = {};
    const groups = [];
    const liveLineKeys = [];
    lines.forEach((l) => {
      let g = byShop[l.shopId];
      if (!g) {
        g = { shopId: l.shopId, shopName: l.shopName, where: this.whereOf(l.shopId), lines: [] };
        byShop[l.shopId] = g;
        groups.push(g);
      }
      const price = format.priceParts(format.yuan(l.price));
      const lineKey = l.dishId + ':' + (l.note || '') + ':' + (l.size || '');
      liveLineKeys.push(lineKey);
      g.lines.push({
        lineKey,
        dishId: l.dishId,
        note: l.note || '',
        size: l.size || '',
        dishName: l.dishName,
        sizeText: l.size ? '(' + l.size + ')' : '',
        noteText: l.note ? '(' + l.note + ')' : '',
        quantity: l.quantity,
        priceText: format.yuan(l.price),
        priceInt: price.int,
        priceDec: price.dec,
        done: !!l.done
      });
    });
    const count = d.cart.reduce((s, l) => s + l.quantity, 0);
    const doneCount = d.cart.filter((l) => l.done).reduce((s, l) => s + l.quantity, 0);
    const todoCents = d.cart.filter((l) => !l.done).reduce((s, l) => s + l.price * l.quantity, 0);
    const prevKeys = this._liveLineKeys || [];
    let swipeSeq = this.data.swipeSeq || 0;
    if (prevKeys.some((key) => liveLineKeys.indexOf(key) < 0)) swipeSeq += 1;
    this._liveLineKeys = liveLineKeys.slice();
    this.setData({
      groups,
      count,
      doneCount,
      todoText: todoCents ? format.yuan(todoCents) : '',
      swipeSeq,
      swipeState: { seq: swipeSeq, keys: liveLineKeys }
    });
    this.syncBadge();
  },

  /* 食堂 + 楼层：到了食堂照着清单找窗口 */
  whereOf(shopId) {
    const shop = store.shopById(shopId);
    const hall = shop ? store.hallById(shop.hallId) : null;
    if (!hall) return '';
    return hall.name + (Array.isArray(hall.floors) && hall.floors.length >= 2 && shop.floor ? ' ' + shop.floor + '楼' : '');
  },

  syncBadge() {
    const bar = typeof this.getTabBar === 'function' ? this.getTabBar() : null;
    if (bar && bar.syncCart) bar.syncCart();
  },

  adjust(e) {
    const { dishid, note, size, delta } = e.currentTarget.dataset;
    sync.markLocalChange();
    store.changeCartQuantity(Number(dishid), note, Number(delta), size);
    this.refresh(true);
    sync.scheduleSync();
  },

  toggleDone(e) {
    const now = Date.now();
    if (this._tickLock && now - this._tickLock < 280) return;
    this._tickLock = now;
    const { dishid, note, size } = e.currentTarget.dataset;
    sync.markLocalChange();
    store.toggleCartDone(Number(dishid), note, size);
    motion.hapticLight();
    this.refresh(true);
    sync.scheduleSync();
    const line = store.load().cart.find((l) =>
      l.dishId === Number(dishid) && (l.note || '') === (note || '') && (l.size || '') === (size || ''));
    if (line && line.done) {
      wx.showToast({ title: '已记入统计', icon: 'none' });
    }
  },

  clearDone() {
    if (!this.data.doneCount) return;
    sync.markLocalChange();
    store.clearDoneCartLines();
    this.refresh(true);
    sync.scheduleSync();
    wx.showToast({ title: '已清理吃过的', icon: 'success' });
  },

  goBrowse() {
    wx.switchTab({ url: '/pages/halls/halls' });
  },

  swipeEat(e) {
    const swipeSeq = (this.data.swipeSeq || 0) + 1;
    this.setData({
      swipeSeq,
      swipeState: { seq: swipeSeq, keys: (this.data.swipeState && this.data.swipeState.keys) || this._liveLineKeys || [] }
    });
    const { dishid, note, size } = e.currentTarget.dataset;
    const line = store.load().cart.find((l) =>
      l.dishId === Number(dishid) && (l.note || '') === (note || '') && (l.size || '') === (size || ''));
    if (line && line.done) return;
    this.toggleDone(e);
  },

  swipeDelete(e) {
    const { dishid, note, size, qty } = e.currentTarget.dataset;
    sync.markLocalChange();
    store.changeCartQuantity(Number(dishid), note, -Math.max(1, Number(qty) || 1), size);
    motion.hapticLight();
    this.refresh(true);
    sync.scheduleSync();
  }
});
