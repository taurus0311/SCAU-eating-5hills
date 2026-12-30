const store = require('../../utils/store');
const sync = require('../../utils/sync');
const imagesUtil = require('../../utils/images');
const format = require('../../utils/format');
const likes = require('../../utils/likes');
const voteIcons = require('../../utils/vote-icons');
const foodImage = require('../../utils/food-image');
const motion = require('../../utils/motion');
const prefsUtil = require('../../utils/prefs');
const share = require('../../utils/share');
const feedback = require('../../utils/feedback');
const layout = require('../../utils/layout');

const TAIL_RE = /(加料|小料|配菜|加购|佐料|蘸料|饮料|饮品)/;

function dishView(x, inCart, likesData) {
  const sizes = Array.isArray(x.sizes) && x.sizes.length
    ? x.sizes.slice().sort((a, b) => (a.price || 0) - (b.price || 0))
    : null;
  return {
    id: x.id,
    name: x.name,
    description: x.description || '',
    price: x.price,
    priceText: format.dishPriceText(x, format.yuan),
    sizes,
    imageId: x.imageId,
    image: store.localImage('dishes', x.id) || foodImage.get(x.category),
    inCart,
    custom: !!x.custom,
    likes: likesData['d:' + x.id] || null,
    mark: '',
    note: ''
  };
}

function dishRender(x) {
  return {
    id: x.id,
    name: x.name,
    description: x.description || '',
    priceText: x.priceText,
    image: x.image,
    inCart: x.inCart,
    custom: x.custom,
    likes: x.likes || null,
    flash: !!x.flash,
    mark: x.mark || '',
    note: x.note || ''
  };
}

function renderGroups(groups) {
  return (groups || []).map((g) => ({
    category: g.category,
    dishes: g.dishes.map(dishRender)
  }));
}

Page({
  data: {
    voteIcons: voteIcons,
    shopId: 0,
    shopName: '',
    shopDescription: '',
    shopImage: '',
    floorText: '',
    category: '全部',
    categories: ['全部'],
    groups: [],
    notice: '',
    noticeHidden: false,
    noticeExpanded: false,
    noticeLong: false,
    headerCompact: false,
    spyCategory: '全部',
    shopLikes: null,
    scrollInto: '',
    scrollTop: 0,
    showForm: false,
    formLeaving: false,
    form: { name: '', category: '', description: '', priceYuan: '', imagePath: '' },
    modal: null,
    modalLeaving: false,
    dishMenu: null,
    menuLeaving: false,
    addedDishId: 0,
    shopMark: '',
    shopNote: '',
    noteDraft: '',
    noteTarget: null,
    showFeedback: false,
    feedbackLeaving: false,
    feedbackTypes: feedback.TYPES,
    feedbackForm: { type: '价格有误/涨价', dishId: 0, dishName: '', priceYuan: '', detail: '' },
    feedbackDishes: [],
    shopMissing: false,
    feedbackSubmitting: false,
    statusBarHeight: 20,
    navPadRight: 96,
    noGlass: false,
    shopSplit: false,
    layoutBp: 'phone',
    keyboardHeight: 0,
    shopImageFailed: false
  },

  applyLayout() {
    this.setData(layout.pageLayoutData());
  },

  onSheetKeyboard(e) {
    const height = (e.detail && e.detail.height) || 0;
    if (height !== this.data.keyboardHeight) this.setData({ keyboardHeight: height });
  },

  onShopImageError() {
    this.setData({ shopImageFailed: true, shopImage: '' });
  },

  onShareAppMessage(res) {
    const shop = store.shopById(this.data.shopId) || {};
    const hall = shop.hallId ? store.hallById(shop.hallId) : null;
    const dishId = res && res.from === 'button' ? Number(res.target.dataset.dishId) || 0 : 0;
    const dish = dishId ? store.dishById(dishId) : null;
    const path = share.shopSharePath(this.data.shopId, dishId, shop);
    return {
      title: path === share.HALLS_PATH
        ? share.localShopShareTitle()
        : share.mealShareTitle({
          hallName: hall ? hall.name : '',
          floor: shop.floor || this.data.floorId,
          shopName: shop.name || this.data.shopName,
          dishName: dish ? dish.name : '菜单',
          priceCents: dish ? dish.price : 0
        }),
      path
    };
  },

  onLoad(query) {
    const shopId = Number(query.shopId || query.id) || 0;
    const floor = Number(query.floor) || 0;
    const shop = store.shopById(shopId);
    const shopName = shop ? shop.name : '店铺不存在';
    const hall = shop ? store.hallById(shop.hallId) : null;
    const floorFinal = floor || (shop && shop.floor) || 0;
    this.setData({
      shopId,
      shopName,
      floorId: floorFinal,
      floorText: floorFinal && hall && hall.floors && hall.floors.length >= 2 ? floorFinal + '楼' : (floor ? floor + '楼' : ''),
      shopMissing: !shop
    });
    /* 定位跳转：dish / dishId 参数，只滚动定位 + 高亮加深，不弹加购弹窗 */
    this._jumpDishId = Number(query.dishId || query.dish) || 0;
    /* 点赞数据：target -> {up, down, my}，页面内缓存，投票后本地即时更新 */
    this._likesData = {};
    this._likesLoaded = false;
    /* 自定义导航：假导航栏需避开状态栏与右上角胶囊 */
    this.applyLayout();
    this._layoutOff = layout.onWindowResize(() => this.applyLayout());
  },

  onShow() {
    this.applyLayout();
    this.refresh();
    /* onHide 断开了分类观察器；菜单没变时 refresh 会直接返回，要在这里接回去 */
    if (!this._spy) this.bindSpy();
    this.unsubscribe();
    this._unsub = getApp().subscribe(() => this.refresh(true));
  },

  onHide() {
    this.unsubscribe();
    this.stopScroll();
    if (this._spy) { this._spy.disconnect(); this._spy = null; }
    likes.flushNow();
    motion.finishExit(this, '_formExitTimer');
    motion.finishExit(this, '_modalExitTimer');
    motion.finishExit(this, '_menuExitTimer');
    motion.finishExit(this, '_feedbackExitTimer');
    motion.clearTimer(this, '_addedTimer');
    if (this.data.addedDishId) this.setData({ addedDishId: 0 });
  },
  onUnload() {
    this.unsubscribe();
    if (this._layoutOff) {
      this._layoutOff();
      this._layoutOff = null;
    }
    this.stopScroll();
    if (this._spy) { this._spy.disconnect(); this._spy = null; }
    likes.flushNow();
    motion.clearTimer(this, '_formExitTimer');
    motion.clearTimer(this, '_modalExitTimer');
    motion.clearTimer(this, '_menuExitTimer');
    motion.clearTimer(this, '_addedTimer');
    motion.clearTimer(this, '_feedbackExitTimer');
  },

  stopScroll() {
    if (this._scrollTimer) {
      clearInterval(this._scrollTimer);
      this._scrollTimer = null;
    }
  },

  noop() {},

  unsubscribe() {
    if (this._unsub) {
      this._unsub();
      this._unsub = null;
    }
  },

  refresh(force) {
    /* 定位跳转：本次渲染完成后用系统平滑滚动定位 + CSS 高亮渐隐 */
    const jumpId = this._jumpDishId;
    if (jumpId) this._jumpDishId = 0;
    const rev = store.revision();
    if (!force && !jumpId && this._ready && this._storeRev === rev &&
        this._shownCategory === this.data.category && this._shownShop === this.data.shopId) {
      return;
    }
    const d = store.load();
    const shop = store.shopById(this.data.shopId);
    const prefs = store.getPrefs();
    const sorted = store.dishesOfShop(this.data.shopId).slice().sort((a, b) => a.id - b.id);
    const cartCount = {};
    d.cart.forEach((l) => { cartCount[l.dishId] = (cartCount[l.dishId] || 0) + l.quantity; });
    const groups = [];
    sorted.forEach((x) => {
      const cat = x.category || '推荐';
      let g = groups.find((y) => y.category === cat);
      if (!g) {
        g = { category: cat, dishes: [] };
        groups.push(g);
      }
      const view = dishView(x, cartCount[x.id] || 0, this._likesData);
      view.mark = prefsUtil.markOf(prefs, 'dishes', x.id);
      view.note = prefsUtil.noteOf(prefs, 'dishes', x.id);
      g.dishes.push(view);
    });

    /* 分类排序：加料/小料/配菜/饮料类沉底，其余保持价目表出现顺序（显式稳定排序） */
    groups.forEach((g, i) => { g._order = i; });
    groups.sort((a, b) =>
      ((TAIL_RE.test(a.category) ? 1 : 0) - (TAIL_RE.test(b.category) ? 1 : 0)) ||
      (a._order - b._order));
    groups.forEach((g) => { delete g._order; });

    const categories = ['全部'].concat(groups.map((g) => g.category));
    let category = this.data.category;
    if (!categories.includes(category)) category = '全部';
    this._allGroups = groups;
    const visible = category === '全部'
      ? groups
      : groups.filter((g) => g.category === category);

    this._storeRev = store.revision();
    this._shownCategory = category;
    this._shownShop = this.data.shopId;
    this._ready = true;
    this.setData({
      shopDescription: shop ? shop.description : '',
      shopImage: shop ? store.localImage('shops', shop.id) : '',
      shopImageFailed: false,
      notice: shop ? (shop.notice || '') : '',
      noticeLong: !!(shop && shop.notice && shop.notice.length > 22),
      categories,
      category,
      spyCategory: category === '全部' ? (this.data.spyCategory || '全部') : category,
      groups: renderGroups(visible),
      shopLikes: this._likesData['s:' + this.data.shopId] || null,
      shopMark: prefsUtil.markOf(prefs, 'shops', this.data.shopId),
      shopNote: prefsUtil.noteOf(prefs, 'shops', this.data.shopId),
      shopMissing: !shop,
      noGlass: !!getApp().globalData.noGlass
    }, () => {
      if (!this._likesLoaded) {
        this._likesLoaded = true;
        this.loadLikes();
      }
      if (jumpId && shop && !this.findDish(jumpId)) {
        wx.showToast({ title: '这道菜已不在当前菜单', icon: 'none' });
      }
      if (jumpId && this.findDish(jumpId)) {
        this.data.groups.forEach((g, gi) => {
          g.dishes.forEach((x, di) => {
            if (x.id === jumpId) this.setData({ ['groups[' + gi + '].dishes[' + di + '].flash']: true });
          });
        });
        this.scrollToDish(jumpId);
      }
      this.bindSpy();
    });
    if (shop && shop.imageId && !this.data.shopImage) {
      imagesUtil.resolve('shops', shop).then((p) => {
        if (p) this.setData({ shopImage: p });
      });
    }
    visible.forEach((g) => {
      g.dishes.forEach((x, i) => {
        if (!x.image && x.imageId) {
          imagesUtil.resolve('dishes', { id: x.id, imageId: x.imageId }).then((p) => {
            if (p) this.setData({ ['groups[' + visible.indexOf(g) + '].dishes[' + i + '].image']: p });
          });
        }
      });
    });
  },

  /* ----- 点赞/点踩（一票制，匿名设备 ID，每日聚合缓存） ----- */

  loadLikes() {
    const targets = ['s:' + this.data.shopId];
    (this._allGroups || this.data.groups).forEach((g) => {
      /* 自加菜的编号只在本机有效，投票会和别人的自加菜混在一起 */
      g.dishes.forEach((x) => { if (!x.custom) targets.push('d:' + x.id); });
    });
    Promise.all(targets.map((t) => likes.get(t).then((v) => [t, v]))).then((pairs) => {
      pairs.forEach(([t, v]) => { this._likesData[t] = v; });
      this.applyLikes();
    });
  },

  patchDishRow(id, patch) {
    const row = this.selectComponent('#dishrow' + id);
    if (row && typeof row.applyLocal === 'function') row.applyLocal(patch);
    const applyMem = (groups) => {
      (groups || []).forEach((g) => {
        (g.dishes || []).forEach((x) => {
          if (x.id === id) Object.assign(x, patch);
        });
      });
    };
    applyMem(this.data.groups);
    applyMem(this._allGroups);
  },

  applyLikes() {
    const shopLikes = this._likesData['s:' + this.data.shopId] || null;
    const patch = {};
    const curShop = this.data.shopLikes;
    if (!curShop || !shopLikes || curShop.up !== shopLikes.up || curShop.down !== shopLikes.down || curShop.my !== shopLikes.my) {
      patch.shopLikes = shopLikes;
    }
    this.data.groups.forEach((g) => {
      g.dishes.forEach((x) => {
        const l = this._likesData['d:' + x.id];
        if (!l) return;
        const prev = x.likes;
        if (!prev || prev.up !== l.up || prev.down !== l.down || prev.my !== l.my) {
          this.patchDishRow(x.id, { likes: l });
        }
      });
    });
    (this._allGroups || []).forEach((g) => {
      g.dishes.forEach((x) => {
        const l = this._likesData['d:' + x.id];
        if (l) x.likes = l;
      });
    });
    if (Object.keys(patch).length) this.setData(patch);
  },

  castVote(target, value, apply) {
    const now = Date.now();
    if (this._voteLock && now - this._voteLock < 280) return;
    this._voteLock = now;
    const cur = this._likesData[target];
    /* 再点一次同向 = 取消；反向 = 改票 */
    const next = likes.vote(target, cur && cur.my === value ? 0 : value);
    this._likesData[target] = next;
    motion.hapticLight();
    apply(next);
  },

  tapShopVote(e) {
    const v = Number(e.currentTarget.dataset.v);
    this.castVote('s:' + this.data.shopId, v, (next) => this.setData({ shopLikes: next }));
  },

  tapDishVote(e) {
    const id = Number((e.detail && e.detail.id) || (e.currentTarget && e.currentTarget.dataset.id));
    const v = Number((e.detail && e.detail.v) || (e.currentTarget && e.currentTarget.dataset.v));
    this.castVote('d:' + id, v, (next) => {
      this.patchDishRow(id, { likes: next });
    });
  },

  /* 缓缓滚到目标菜：easeInOut，时长随距离伸缩，只此一条动画 */
  scrollToDish(id) {
    const q = wx.createSelectorQuery();
    q.select('.dish-list').fields({ rect: true, scrollOffset: true });
    q.select('#dishrow' + id).boundingClientRect();
    q.exec((res) => {
      if (!res || !res[0] || !res[1]) return;
      const list = res[0];
      const dish = res[1];
      const start = list.scrollTop || 0;
      /* 落点：目标菜停在列表可视区正中间；高度取不到时退化为贴顶，绝不让 NaN 进入 scroll-top */
      let listH = list.height;
      if (listH == null || isNaN(listH)) listH = (list.bottom || 0) - (list.top || 0);
      let dishH = dish.height;
      if (dishH == null || isNaN(dishH)) dishH = (dish.bottom || 0) - (dish.top || 0);
      const center = (listH > 0 && dishH > 0 && !isNaN(listH) && !isNaN(dishH))
        ? (listH - dishH) / 2 : 0;
      const target = Math.max(0, start + (dish.top - list.top) - center);
      const dist = Math.abs(target - start);
      const dur = Math.min(1667, Math.max(750, dist)); /* 1.2x 提速：原 min(2000, max(900, dist*1.2)) ÷ 1.2 */
      const t0 = Date.now();
      if (this._scrollTimer) clearInterval(this._scrollTimer);
      /* 32ms 一步（30fps）：跨线程 setData 次数减半，真机不掉帧；不取整，减速末端也不跳像素 */
      this._scrollTimer = setInterval(() => {
        const p = Math.min(1, (Date.now() - t0) / dur);
        const e = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
        this.setData({ scrollTop: Math.round((start + (target - start) * e) * 10) / 10 });
        if (p >= 1) {
          clearInterval(this._scrollTimer);
          this._scrollTimer = null;
        }
      }, 32);
    });
  },

  /* ----- 分类筛选 ----- */

  /* 备注随滚动收起/展开：>100px 收起、<60px 展开（迟滞防抖动） */
  onDishScroll(e) {
    const top = e.detail.scrollTop || 0;
    this._lastDishTop = top;
    const patch = {};
    if (!this.data.noticeHidden && top > 100) patch.noticeHidden = true;
    else if (this.data.noticeHidden && top < 60) patch.noticeHidden = false;
    if (!this.data.headerCompact && top > 80) patch.headerCompact = true;
    else if (this.data.headerCompact && top < 40) patch.headerCompact = false;
    if (Object.keys(patch).length) this.setData(patch);
  },

  /* 到顶必然触发（120px 余量内）：无条件展开，绝不卡住 */
  onDishListTop() {
    if (this.data.noticeHidden || this.data.headerCompact) {
      this.setData({ noticeHidden: false, headerCompact: false });
    }
  },

  /* 兜底：手指松开时若已接近顶部，直接展开 */
  onDishTouchEnd() {
    if (!this.data.noticeHidden) return;
    const q = wx.createSelectorQuery();
    q.select('.dish-list').fields({ scrollOffset: true });
    q.exec((res) => {
      const top = (res && res[0] && res[0].scrollTop) || 0;
      if (top < 60) this.setData({ noticeHidden: false });
    });
  },

  goBack() { wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/halls/halls' }) }); },

  setCategory(e) {
    const category = e.currentTarget.dataset.category;
    if (this.data.category === '全部' && category !== '全部') {
      const idx = (this.data.groups || []).findIndex((g) => g.category === category);
      if (idx >= 0) {
        this.scrollToAnchor('cat' + idx, category);
        return;
      }
    }
    if (category === this.data.category) {
      this.scrollToAnchor('listTop', this.data.spyCategory);
      return;
    }
    this.setData({ category, spyCategory: category, scrollInto: '' });
    this.refresh(true);
  },

  /* scroll-into-view 的值不变就不会再滚：先清空，下一次渲染再设回去 */
  scrollToAnchor(anchor, spyCategory) {
    this.stopScroll();
    if (this.data.scrollInto === anchor) {
      this.setData({ scrollInto: '' }, () => this.setData({ spyCategory, scrollInto: anchor }));
    } else {
      this.setData({ spyCategory, scrollInto: anchor });
    }
  },

  toggleNotice() {
    this.setData({ noticeExpanded: !this.data.noticeExpanded });
  },

  bindSpy() {
    if (this._spy) {
      this._spy.disconnect();
      this._spy = null;
    }
    if (this.data.category !== '全部' || !wx.createIntersectionObserver) return;
    const spy = wx.createIntersectionObserver(this, { observeAll: true, thresholds: [0.2] });
    spy.relativeTo('.dish-list', { top: -8 }).observe('.cat-anchor', (res) => {
      if (!res || res.intersectionRatio <= 0) return;
      const cat = res.dataset && res.dataset.category;
      if (cat && cat !== this.data.spyCategory) this.setData({ spyCategory: cat });
    });
    this._spy = spy;
  },

  /* ----- 加购弹窗 ----- */

  openDish(e) {
    const id = Number((e.detail && e.detail.id) || (e.currentTarget && e.currentTarget.dataset.id));
    const dish = this.findDish(id);
    if (!dish) return;
    const shop = store.shopById(this.data.shopId);
    const rawToppings = shop && Array.isArray(shop.toppings) ? shop.toppings : [];
    const sizes = dish.sizes
      ? dish.sizes.slice().sort((a, b) => (a.price || 0) - (b.price || 0))
        .map((s) => ({ name: s.name, price: s.price, priceText: format.yuan(s.price) }))
      : null;
    const base = sizes ? sizes[0].price : dish.price;
    this.setData({
      modal: {
        id, name: dish.name, quantity: 1,
        sizes,
        size: sizes ? sizes[0].name : '',
        price: base,
        basePrice: base,
        priceText: format.yuan(base),
        toppings: rawToppings.map((t) => ({ name: t.name, price: t.price, priceText: format.yuan(t.price), on: false }))
      }
    });
  },

  /* 小料多选（奶茶式）：切换勾选并实时更新合计价 */
  tapTopping(e) {
    const name = e.currentTarget.dataset.name;
    const m = this.data.modal;
    if (!m || !m.toppings) return;
    const toppings = m.toppings.map((t) => (t.name === name ? Object.assign({}, t, { on: !t.on }) : t));
    const sum = toppings.reduce((s, t) => s + (t.on ? t.price : 0), 0);
    const price = m.basePrice + sum;
    this.setData({ 'modal.toppings': toppings, 'modal.price': price, 'modal.priceText': format.yuan(price) });
  },

  findDish(id) {
    let found = null;
    (this._allGroups || this.data.groups).forEach((g) => {
      g.dishes.forEach((x) => { if (x.id === id) found = x; });
    });
    return found;
  },

  closeModal() {
    if (!this.data.modal || this.data.modalLeaving) return;
    motion.playExit(this, 'modalLeaving', '_modalExitTimer', () => {
      this.setData({ modal: null, modalLeaving: false, keyboardHeight: 0 });
    });
  },

  markAdded(id) {
    this.setData({ addedDishId: id });
    motion.clearTimer(this, '_addedTimer');
    this._addedTimer = setTimeout(() => {
      this._addedTimer = null;
      if (this.data.addedDishId === id) this.setData({ addedDishId: 0 });
    }, 420);
  },

  modalMinus() {
    const m = this.data.modal;
    if (m.quantity > 1) this.setData({ 'modal.quantity': m.quantity - 1 });
  },

  modalPlus() {
    this.setData({ 'modal.quantity': this.data.modal.quantity + 1 });
  },

  tapSize(e) {
    const name = e.currentTarget.dataset.size;
    const s = (this.data.modal.sizes || []).find((x) => x.name === name);
    if (!s) return;
    const sum = (this.data.modal.toppings || []).reduce((acc, t) => acc + (t.on ? t.price : 0), 0);
    const price = s.price + sum;
    this.setData({
      'modal.size': name,
      'modal.basePrice': s.price,
      'modal.price': price,
      'modal.priceText': format.yuan(price)
    });
  },

  warnMarketPrice(price) {
    if (price) return;
    wx.showToast({ title: '时价菜按 0 元记入清单', icon: 'none' });
  },

  confirmAdd() {
    const m = this.data.modal;
    if (!m || this._adding) return;
    this._adding = true;
    try {
      /* 勾选的小料编码进 note：「加牛蹄+加面筋」，购物车/清单/统计沿用现有链路显示 */
      const picked = (m.toppings || []).filter((t) => t.on).map((t) => t.name);
      const note = picked.length ? picked.map((n) => '加' + n).join('+') : '';
      sync.markLocalChange();
      store.addToCart(m.id, note, m.quantity, m.size || '');
      motion.hapticLight();
      this.markAdded(m.id);
      this.closeModal();
      this.patchDishRow(m.id, { inCart: store.cartCountOfDish(m.id) });
      try { getApp().bumpCartBadge(); } catch (err) { /* 非页面栈时忽略 */ }
      sync.scheduleSync();
      if (!m.price) this.warnMarketPrice(0);
      else wx.showToast({ title: '已存入想吃清单', icon: 'success' });
    } finally {
      this._adding = false;
    }
  },

  quickAdd(e) {
    if (this._adding) return;
    const id = Number((e.detail && e.detail.id) || (e.currentTarget && e.currentTarget.dataset.id));
    const dish = this.findDish(id);
    // 多规格菜品（如小份/大份）必须先弹窗选规格
    if (dish && dish.sizes && dish.sizes.length) {
      this.openDish({ detail: { id: id }, currentTarget: { dataset: { id: id } } });
      return;
    }
    this._adding = true;
    try {
      sync.markLocalChange();
      store.addToCart(id, '', 1);
      motion.hapticLight();
      this.markAdded(id);
      this.patchDishRow(id, { inCart: store.cartCountOfDish(id) });
      try { getApp().bumpCartBadge(); } catch (err) { /* 非页面栈时忽略 */ }
      sync.scheduleSync();
      if (dish && !dish.price) this.warnMarketPrice(0);
      else wx.showToast({ title: '已存入想吃清单', icon: 'success' });
    } finally {
      this._adding = false;
    }
  },

  /* ----- 添加菜品 ----- */

  toggleForm() {
    if (this.data.showForm) {
      this.closeForm();
      return;
    }
    this.setData({
      showForm: true,
      formLeaving: false,
      form: { name: '', category: '', description: '', priceYuan: '', imagePath: '' }
    });
  },

  closeForm() {
    if (!this.data.showForm || this.data.formLeaving) return;
    motion.playExit(this, 'formLeaving', '_formExitTimer', () => {
      this.setData({ showForm: false, formLeaving: false, keyboardHeight: 0 });
    });
  },

  onFormInput(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({ ['form.' + field]: e.detail.value });
  },

  pickDishImage() {
    wx.chooseImage({
      count: 1,
      sizeType: ['compressed'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const path = res.tempFilePaths && res.tempFilePaths[0];
        if (!path) return;
        this.setData({ 'form.imagePath': store.persistTempImage(path) });
      }
    });
  },

  saveDish() {
    const f = this.data.form;
    const name = f.name.trim();
    const priceCents = Math.round(parseFloat(f.priceYuan) * 100);
    if (!name) {
      wx.showToast({ title: '请输入菜品名称', icon: 'none' });
      return;
    }
    if (!isFinite(priceCents) || priceCents <= 0) {
      wx.showToast({ title: '请输入有效价格', icon: 'none' });
      return;
    }
    sync.markLocalChange();
    const id = store.addDish(this.data.shopId, name, f.category.trim(), f.description.trim(), priceCents);
    if (f.imagePath) store.setLocalImage('dishes', id, f.imagePath);
    this.setData({ showForm: false, formLeaving: false, keyboardHeight: 0, form: { name: '', category: '', description: '', priceYuan: '', imagePath: '' } });
    this.refresh(true);
    sync.scheduleSync();
    wx.showToast({ title: '已添加', icon: 'success' });
  },

  toggleShopMark(e) {
    const mark = e.currentTarget.dataset.mark;
    store.savePrefs(prefsUtil.toggleMark(store.getPrefs(), 'shops', this.data.shopId, mark));
    motion.hapticLight();
    this.refresh(true);
  },

  /* ----- 菜品「⋯」菜单 ----- */

  openDishMenu(e) {
    const id = Number(e.detail && e.detail.id);
    const dish = store.dishById(id);
    if (!dish) return;
    const prefs = store.getPrefs();
    this.setData({
      menuLeaving: false,
      dishMenu: {
        id,
        name: dish.name,
        custom: !!dish.custom,
        mark: prefsUtil.markOf(prefs, 'dishes', id),
        note: prefsUtil.noteOf(prefs, 'dishes', id)
      }
    });
  },

  closeDishMenu() {
    if (!this.data.dishMenu || this.data.menuLeaving) return;
    motion.playExit(this, 'menuLeaving', '_menuExitTimer', () => {
      this.setData({ dishMenu: null, menuLeaving: false });
    });
  },

  menuMark(e) {
    if (!this.data.dishMenu) return;
    const id = this.data.dishMenu.id;
    store.savePrefs(prefsUtil.toggleMark(store.getPrefs(), 'dishes', id, e.currentTarget.dataset.mark));
    const mark = prefsUtil.markOf(store.getPrefs(), 'dishes', id);
    motion.hapticLight();
    this.patchDishRow(id, { mark });
    this.closeDishMenu();
    wx.showToast({ title: mark === 'fav' ? '已收藏' : (mark === 'ban' ? '已标为踩雷' : '已取消'), icon: 'none' });
  },

  menuNote() {
    if (!this.data.dishMenu) return;
    const { id, note } = this.data.dishMenu;
    this.setData({ dishMenu: null, noteTarget: { kind: 'dishes', id }, noteDraft: note });
  },

  menuDelete() {
    if (!this.data.dishMenu) return;
    const id = this.data.dishMenu.id;
    this.setData({ dishMenu: null });
    this.askDeleteDish(id);
  },

  askDeleteDish(id) {
    const dish = store.dishById(id);
    if (!dish || !dish.custom) return;
    wx.showModal({
      title: '删除菜品',
      content: '删掉你添加的「' + dish.name + '」？清单里的这道菜也会一起移除，吃过的记录会保留。',
      confirmText: '删除',
      confirmColor: '#B64035',
      success: (res) => {
        if (!res.confirm) return;
        sync.markLocalChange();
        store.deleteDish(id);
        this.refresh(true);
        sync.scheduleSync();
      }
    });
  },

  editShopNote() {
    this.setData({ noteTarget: { kind: 'shops', id: this.data.shopId }, noteDraft: this.data.shopNote || '' });
  },

  onNoteInput(e) {
    this.setData({ noteDraft: (e.detail.value || '').slice(0, 60) });
  },

  saveNote() {
    const t = this.data.noteTarget;
    if (!t) return;
    store.savePrefs(prefsUtil.setNote(store.getPrefs(), t.kind, t.id, this.data.noteDraft));
    const note = prefsUtil.noteOf(store.getPrefs(), t.kind, t.id);
    this.setData({ noteTarget: null, noteDraft: '', keyboardHeight: 0, shopNote: t.kind === 'shops' ? note : this.data.shopNote });
    if (t.kind === 'dishes') this.patchDishRow(t.id, { note: note });
  },

  closeNote() {
    this.setData({ noteTarget: null, noteDraft: '', keyboardHeight: 0 });
  },

  openFeedback() {
    if (this.data.shopMissing) {
      wx.showToast({ title: '店铺不存在，无法上报', icon: 'none' });
      return;
    }
    const dishes = store.dishesOfShop(this.data.shopId).map((x) => ({ id: x.id, name: x.name }));
    this.setData({
      showFeedback: true,
      feedbackLeaving: false,
      feedbackDishes: dishes,
      feedbackForm: { type: '价格有误/涨价', dishId: 0, dishName: '', priceYuan: '', detail: '' }
    });
  },

  closeFeedback() {
    if (!this.data.showFeedback || this.data.feedbackLeaving) return;
    motion.playExit(this, 'feedbackLeaving', '_feedbackExitTimer', () => {
      this.setData({ showFeedback: false, feedbackLeaving: false, keyboardHeight: 0 });
    });
  },

  setFeedbackType(e) {
    this.setData({ 'feedbackForm.type': e.currentTarget.dataset.type });
  },

  pickFeedbackDish(e) {
    const id = Number(e.currentTarget.dataset.id) || 0;
    const dish = store.dishById(id);
    this.setData({
      'feedbackForm.dishId': id,
      'feedbackForm.dishName': dish ? dish.name : ''
    });
  },

  onFeedbackInput(e) {
    const field = e.currentTarget.dataset.field;
    const patch = { ['feedbackForm.' + field]: e.detail.value };
    /* 手动改了菜名，就不再是之前点选的那道菜 */
    if (field === 'dishName') patch['feedbackForm.dishId'] = 0;
    this.setData(patch);
  },

  submitFeedback() {
    if (this.data.feedbackSubmitting) return;
    const f = this.data.feedbackForm;
    const shop = store.shopById(this.data.shopId);
    if (!shop) {
      wx.showToast({ title: '店铺不存在，无法上报', icon: 'none' });
      return;
    }
    const priceYuan = String(f.priceYuan == null ? '' : f.priceYuan).trim();
    const priceCents = priceYuan === '' ? null : Math.round(parseFloat(priceYuan) * 100);
    this.setData({ feedbackSubmitting: true });
    wx.showLoading({ title: '提交中', mask: true });
    feedback.submit({
      type: f.type,
      hallId: shop.hallId,
      shopId: this.data.shopId,
      shopName: shop.name,
      dishId: f.dishId,
      dishName: f.dishName,
      suggestedPrice: priceCents,
      detail: f.detail,
      menuVersion: store.menuInfo().version
    }).then(() => {
      wx.hideLoading();
      this.setData({ feedbackSubmitting: false });
      this.closeFeedback();
      wx.showToast({ title: '已提交，感谢纠错', icon: 'success' });
    }).catch((err) => {
      wx.hideLoading();
      this.setData({ feedbackSubmitting: false });
      wx.showToast({ title: (err && err.errMsg) || '提交失败', icon: 'none' });
    });
  }
});
