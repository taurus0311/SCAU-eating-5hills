const store = require('../../utils/store');
const sync = require('../../utils/sync');
const imagesUtil = require('../../utils/images');
const format = require('../../utils/format');
const likes = require('../../utils/likes');
const voteIcons = require('../../utils/vote-icons');
const foodImage = require('../../utils/food-image');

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
    shopLikes: null,
    scrollInto: '',
    scrollTop: 0,
    showForm: false,
    form: { name: '', category: '', description: '', priceYuan: '', imagePath: '' },
    modal: null
  },

  onShareAppMessage() {
    const name = this.data.shopName || '华农食堂';
    const where = this.data.floorText ? ' ' + this.data.floorText : '';
    return {
      title: name + where + '的菜单 · 华农食堂',
      path: '/pages/shop/shop?shopId=' + this.data.shopId +
        '&name=' + encodeURIComponent(name) + '&floor=' + (this.data.floorId || 0)
    };
  },

  onLoad(query) {
    const shopId = Number(query.shopId) || 0;
    let shopName = query.name || '店铺';
    try { shopName = decodeURIComponent(shopName); } catch (e) { /* 非法百分号序列时沿用原字符串 */ }
    const floor = Number(query.floor) || 0;
    this.setData({ shopId, shopName, floorId: floor, floorText: floor ? floor + '楼' : '' });
    /* 定位跳转：dish 参数，只滚动定位 + 高亮加深，不弹加购弹窗 */
    this._jumpDishId = Number(query.dish) || 0;
    /* 点赞数据：target -> {up, down, my}，页面内缓存，投票后本地即时更新 */
    this._likesData = {};
    this._likesLoaded = false;
    /* 自定义导航：假导航栏需避开状态栏 */
    const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    this.setData({ statusBarHeight: win.statusBarHeight || 20 });
  },

  onShow() {
    this.refresh();
    this.unsubscribe();
    this._unsub = getApp().subscribe(() => this.refresh());
  },

  onHide() { this.unsubscribe(); this.stopScroll(); likes.flushNow(); },
  onUnload() { this.unsubscribe(); this.stopScroll(); likes.flushNow(); },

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

  refresh() {
    /* 定位跳转：本次渲染完成后用系统平滑滚动定位 + CSS 高亮渐隐 */
    const jumpId = this._jumpDishId;
    if (jumpId) this._jumpDishId = 0;
    const d = store.load();
    const shop = d.shops.find((s) => s.id === this.data.shopId);
    const sorted = d.dishes
      .filter((x) => x.shopId === this.data.shopId)
      .sort((a, b) => a.id - b.id);
    const groups = [];
    sorted.forEach((x) => {
      const cat = x.category || '推荐';
      let g = groups.find((y) => y.category === cat);
      if (!g) {
        g = { category: cat, dishes: [] };
        groups.push(g);
      }
      const inCart = d.cart
        .filter((l) => l.dishId === x.id)
        .reduce((s, l) => s + l.quantity, 0);
      const sizes = Array.isArray(x.sizes) && x.sizes.length
        ? x.sizes.slice().sort((a, b) => (a.price || 0) - (b.price || 0))
        : null;
      g.dishes.push({
        id: x.id,
        name: x.name,
        description: x.description || '',
        price: x.price,
        priceText: sizes && sizes.length > 1
          ? sizes.map((s) => format.yuan(s.price)).join(' / ')
          : (x.price ? format.yuan(x.price) : '时价'),
        sizes,
        imageId: x.imageId,
        image: store.localImage('dishes', x.id) || foodImage.get(x.category),
        inCart,
        likes: this._likesData['d:' + x.id] || null
      });
    });

    /* 分类排序：加料/小料/配菜/饮料类沉底，其余保持价目表出现顺序（显式稳定排序） */
    const TAIL_RE = /(加料|小料|配菜|加购|佐料|蘸料|饮料|饮品)/;
    groups.forEach((g, i) => { g._order = i; });
    groups.sort((a, b) =>
      ((TAIL_RE.test(a.category) ? 1 : 0) - (TAIL_RE.test(b.category) ? 1 : 0)) ||
      (a._order - b._order));
    groups.forEach((g) => { delete g._order; });

    const categories = ['全部'].concat(groups.map((g) => g.category));
    let category = this.data.category;
    if (!categories.includes(category)) category = '全部';
    const visible = category === '全部'
      ? groups
      : groups.filter((g) => g.category === category);

    this.setData({
      shopDescription: shop ? shop.description : '',
      shopImage: shop ? store.localImage('shops', shop.id) : '',
      notice: shop ? (shop.notice || '') : '',
      categories,
      category,
      groups: visible,
      shopLikes: this._likesData['s:' + this.data.shopId] || null
    }, () => {
      if (!this._likesLoaded) {
        this._likesLoaded = true;
        this.loadLikes();
      }
      if (jumpId && this.findDish(jumpId)) {
        this.data.groups.forEach((g, gi) => {
          g.dishes.forEach((x, di) => {
            if (x.id === jumpId) this.setData({ ['groups[' + gi + '].dishes[' + di + '].flash']: true });
          });
        });
        this.scrollToDish(jumpId);
      }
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
    this.data.groups.forEach((g) => {
      g.dishes.forEach((x) => targets.push('d:' + x.id));
    });
    Promise.all(targets.map((t) => likes.get(t).then((v) => [t, v]))).then((pairs) => {
      pairs.forEach(([t, v]) => { this._likesData[t] = v; });
      this.applyLikes();
    });
  },

  applyLikes() {
    const patch = { shopLikes: this._likesData['s:' + this.data.shopId] || null };
    this.data.groups.forEach((g, gi) => {
      g.dishes.forEach((x, di) => {
        const l = this._likesData['d:' + x.id];
        if (l) patch['groups[' + gi + '].dishes[' + di + '].likes'] = l;
      });
    });
    this.setData(patch);
  },

  castVote(target, value, apply) {
    const cur = this._likesData[target];
    /* 再点一次同向 = 取消；反向 = 改票 */
    const next = likes.vote(target, cur && cur.my === value ? 0 : value);
    this._likesData[target] = next;
    apply(next);
  },

  tapShopVote(e) {
    const v = Number(e.currentTarget.dataset.v);
    this.castVote('s:' + this.data.shopId, v, (next) => this.setData({ shopLikes: next }));
  },

  tapDishVote(e) {
    const id = Number(e.currentTarget.dataset.id);
    const v = Number(e.currentTarget.dataset.v);
    this.castVote('d:' + id, v, (next) => {
      this.data.groups.forEach((g, gi) => {
        g.dishes.forEach((x, di) => {
          if (x.id === id) this.setData({ ['groups[' + gi + '].dishes[' + di + '].likes']: next });
        });
      });
    });
  },

  /* 缓缓滚到目标菜：easeInOut，时长随距离伸缩，只此一条动画 */
  scrollToDish(id) {
    const q = wx.createSelectorQuery();
    q.select('.dish-list').fields({ rect: true, scrollOffset: true });
    q.select('#dish' + id).boundingClientRect();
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
    if (!this.data.noticeHidden && top > 100) {
      this.setData({ noticeHidden: true });
    } else if (this.data.noticeHidden && top < 60) {
      this.setData({ noticeHidden: false });
    }
  },

  /* 到顶必然触发（120px 余量内）：无条件展开，绝不卡住 */
  onDishListTop() {
    if (this.data.noticeHidden) this.setData({ noticeHidden: false });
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
    if (category === this.data.category) return;
    this.setData({ category });
    this.refresh();
  },

  /* ----- 加购弹窗 ----- */

  openDish(e) {
    const id = Number(e.currentTarget.dataset.id);
    const dish = this.findDish(id);
    if (!dish) return;
    const d = store.load();
    const shop = d.shops.find((s) => s.id === this.data.shopId);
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
    this.data.groups.forEach((g) => {
      g.dishes.forEach((x) => { if (x.id === id) found = x; });
    });
    return found;
  },

  closeModal() { this.setData({ modal: null }); },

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
    if (!m) return;
    /* 勾选的小料编码进 note：「加牛蹄+加面筋」，购物车/清单/统计沿用现有链路显示 */
    const picked = (m.toppings || []).filter((t) => t.on).map((t) => t.name);
    const note = picked.length ? picked.map((n) => '加' + n).join('+') : '';
    sync.markLocalChange();
    store.changeCartQuantity(m.id, note, m.quantity, m.size || '');
    this.setData({ modal: null });
    this.refresh();
    sync.scheduleSync();
    if (!m.price) this.warnMarketPrice(0);
    else wx.showToast({ title: '已存入想吃清单', icon: 'success' });
  },

  quickAdd(e) {
    const id = Number(e.currentTarget.dataset.id);
    const dish = this.findDish(id);
    // 多规格菜品（如小份/大份）必须先弹窗选规格
    if (dish && dish.sizes && dish.sizes.length) {
      this.openDish(e);
      return;
    }
    sync.markLocalChange();
    store.changeCartQuantity(id, '', 1);
    this.refresh();
    sync.scheduleSync();
    if (dish && !dish.price) this.warnMarketPrice(0);
    else wx.showToast({ title: '已存入想吃清单', icon: 'success' });
  },

  /* ----- 添加菜品 ----- */

  toggleForm() {
    this.setData({
      showForm: !this.data.showForm,
      form: { name: '', category: '', description: '', priceYuan: '', imagePath: '' }
    });
  },

  closeForm() { this.setData({ showForm: false }); },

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
    this.setData({ showForm: false, form: { name: '', category: '', description: '', priceYuan: '', imagePath: '' } });
    this.refresh();
    sync.scheduleSync();
    wx.showToast({ title: '已添加', icon: 'success' });
  }
});
