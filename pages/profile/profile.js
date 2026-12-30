const store = require('../../utils/store');
const config = require('../../config');
const likes = require('../../utils/likes');
const voteIcons = require('../../utils/vote-icons');
const motion = require('../../utils/motion');
const prefsUtil = require('../../utils/prefs');
const menuSync = require('../../utils/menuSync');

/* 作者点赞目标：全 app 唯一 */
const AUTHOR_TARGET = 'a:app';

Page({
  data: {
    version: config.VERSION,
    shopCount: 0,
    dishCount: 0,
    voteIcons: voteIcons,
    authorLikes: null,
    favItems: [],
    banItems: [],
    menuVersion: 0,
    menuSourceText: '内置',
    checkingMenu: false,
    showTools: false
  },

  onShareAppMessage() {
    return { title: '华农食堂 · 六大食堂菜单随手查', path: '/pages/halls/halls' };
  },

  goHalls() {
    wx.switchTab({ url: '/pages/halls/halls' });
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      const bar = this.getTabBar();
      if (bar.data.selected !== 3) bar.setData({ selected: 3 });
      if (bar.syncCart) bar.syncCart();
    }
    this.refresh();
    this.refreshMenuInfo();
    /* 作者点赞：本地即时显示（含自己的票），后台拉汇总校准 */
    likes.get(AUTHOR_TARGET).then((v) => {
      if (!v) return;
      const cur = this.data.authorLikes;
      if (cur && cur.up === v.up && cur.down === v.down && cur.my === v.my) return;
      this.setData({ authorLikes: v });
    });
  },

  onHide() { likes.flushNow(); },
  onUnload() { likes.flushNow(); },

  /* 导出菜单数据包只有维护者用得到：连点 5 次版本号才显示 */
  tapVersion() {
    if (this.data.showTools) return;
    const now = Date.now();
    this._versionTaps = now - (this._versionTapAt || 0) < 800 ? this._versionTaps + 1 : 1;
    this._versionTapAt = now;
    if (this._versionTaps < 5) return;
    this.setData({ showTools: true });
    wx.showToast({ title: '已显示维护工具', icon: 'none' });
  },

  exportSeed() {
    const payload = store.exportSeed();
    const text = 'module.exports = ' + JSON.stringify(payload, null, 2) + ';\n';
    wx.setClipboardData({
      data: text,
      success: () => {
        wx.showToast({ title: '已复制菜单数据包', icon: 'success' });
      }
    });
  },

  tapAuthorVote(e) {
    const now = Date.now();
    if (this._voteLock && now - this._voteLock < 280) return;
    this._voteLock = now;
    const v = Number(e.currentTarget.dataset.v);
    const cur = this.data.authorLikes;
    const cancel = cur && cur.my === v;
    /* 再点一次同向 = 取消；反向 = 改票 */
    const next = likes.vote(AUTHOR_TARGET, cancel ? 0 : v);
    motion.hapticLight();
    this.setData({ authorLikes: next });
    if (!cancel) {
      wx.showToast({
        title: v === 1 ? '祝你天天开心！' : '作者会更加努力的',
        icon: 'none',
        duration: 800
      });
    }
  },

  collectMarks(ids, kind, mark) {
    const prefs = store.getPrefs();
    return (ids || []).map((id) => {
      if (kind === 'shops') {
        const shop = store.shopById(id);
        if (!shop) return null;
        return {
          key: 's' + id,
          kind: 'shops',
          id,
          shopId: id,
          title: shop.name,
          note: prefsUtil.noteOf(prefs, 'shops', id),
          mark
        };
      }
      const dish = store.dishById(id);
      if (!dish) return null;
      const shop = store.shopById(dish.shopId);
      return {
        key: 'd' + id,
        kind: 'dishes',
        id,
        shopId: dish.shopId,
        dishId: id,
        title: dish.name,
        sub: shop ? shop.name : '',
        note: prefsUtil.noteOf(prefs, 'dishes', id),
        mark
      };
    }).filter(Boolean);
  },

  openMark(e) {
    const { shopId, dishId } = e.currentTarget.dataset;
    wx.navigateTo({ url: '/pages/shop/shop?shopId=' + shopId + '&dish=' + (dishId || 0) });
  },

  refresh() {
    const rev = store.revision();
    if (this._ready && this._storeRev === rev) return;
    this._storeRev = rev;
    this._ready = true;
    const d = store.load();
    const prefs = store.getPrefs();
    this.setData({
      shopCount: d.shops.length,
      dishCount: d.dishes.length,
      favItems: this.collectMarks(prefs.favShops, 'shops', 'fav').concat(this.collectMarks(prefs.favDishes, 'dishes', 'fav')),
      banItems: this.collectMarks(prefs.banShops, 'shops', 'ban').concat(this.collectMarks(prefs.banDishes, 'dishes', 'ban'))
    });
  },

  refreshMenuInfo() {
    const info = store.menuInfo();
    this.setData({
      menuVersion: info.version,
      menuSourceText: info.source === 'remote' ? '云端' : '内置'
    });
  },

  checkMenuUpdate() {
    if (this.data.checkingMenu) return;
    this.setData({ checkingMenu: true });
    menuSync.checkForUpdate({ force: true }).then((res) => {
      this.setData({ checkingMenu: false });
      this.refreshMenuInfo();
      this._ready = false;
      this.refresh();
      if (res && res.applied) wx.showToast({ title: '菜单已更新到 v' + res.version, icon: 'success' });
      else if (res && res.ok) wx.showToast({ title: '已是最新菜单', icon: 'none' });
      else wx.showToast({ title: (res && res.error) || '检查失败，仍使用当前菜单', icon: 'none' });
    }).catch(() => {
      this.setData({ checkingMenu: false });
      wx.showToast({ title: '检查失败，仍使用当前菜单', icon: 'none' });
    });
  }
});
