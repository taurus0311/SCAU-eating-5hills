const api = require('./utils/api');
const sync = require('./utils/sync');
const store = require('./utils/store');
const config = require('./config');
const likes = require('./utils/likes');
const menuSync = require('./utils/menuSync');
const layout = require('./utils/layout');

App({
  globalData: {
    status: '仅保存在本机',
    conflict: false,
    account: null,
    cartBumpAt: 0,
    noGlass: false,
    layoutBp: 'phone'
  },

  bumpCartBadge() {
    /* 只记时间，标签栏下次显示时读取；通知页面会让店铺页每点一次 ＋ 就整页重绘 */
    this.globalData.cartBumpAt = Date.now();
  },
  _listeners: [],
  _syncing: false,

  onLaunch() {
    /* 云开发初始化：点赞/点踩（likes 云函数）依赖此调用，必须在任何 callFunction 之前 */
    if (wx.cloud) {
      wx.cloud.init({ env: config.CLOUD_ENV, traceUser: true });
    }
    const metrics = layout.getNavMetrics();
    this.globalData.layoutBp = metrics.breakpoint;
    layout.detectGlassDowngrade((noGlass) => {
      this.globalData.noGlass = !!noGlass;
      this.notify();
    });
    /* 各页面自己监听尺寸并重排，这里不用通知它们重新取数 */
    layout.onWindowResize(() => {
      this.globalData.layoutBp = layout.getNavMetrics().breakpoint;
    });
    store.init();
    /* 新菜单生效后让当前页面重新取数，否则首页会一直停在旧店铺列表 */
    menuSync.checkInBackground().then((res) => {
      if (res && res.applied) this.notify();
    });
    /* 空闲时再预热搜索小写索引，避免拖慢冷启动 */
    setTimeout(() => {
      try { store.ensureSearchIndex(); } catch (e) { /* 预热失败不影响浏览 */ }
    }, 480);
    wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
    sync.onStatus((payload) => this.setStatus(payload));
    this.refreshAccount();
    wx.onNetworkStatusChange((res) => {
      if (res.isConnected) {
        this.autoSync();
      } else if (this.globalData.account) {
        this.setStatus({ text: '离线使用 · 本机数据可用' });
      }
    });
    this.autoSync();
  },

  onShow() {
    this.autoSync();
  },

  onHide() {
    likes.flushNow();
  },

  setStatus(payload) {
    if (typeof payload === 'string') payload = { text: payload };
    this.globalData.status = payload.text;
    this.globalData.conflict = !!payload.conflict;
    this.notify();
  },

  refreshAccount() {
    const session = api.getSession();
    this.globalData.account = session ? { id: session.id, email: session.email } : null;
    this.notify();
  },

  subscribe(fn) {
    this._listeners.push(fn);
    return () => {
      const i = this._listeners.indexOf(fn);
      if (i >= 0) this._listeners.splice(i, 1);
    };
  },

  notify() {
    this._listeners.slice().forEach((fn) => {
      try { fn(); } catch (e) { /* 页面已销毁时忽略 */ }
    });
  },

  autoSync() {
    if (this._syncing) return;
    const session = api.getSession();
    if (!session || !session.token) return;
    this._syncing = true;
    sync.syncNow()
      .then(() => { this._syncing = false; })
      .catch(() => { this._syncing = false; });
  }
});
