const store = require('../../utils/store');
const config = require('../../config');
const likes = require('../../utils/likes');
const voteIcons = require('../../utils/vote-icons');

/* 作者点赞目标：全 app 唯一 */
const AUTHOR_TARGET = 'a:app';

Page({
  data: {
    version: config.VERSION,
    shopCount: 0,
    dishCount: 0,
    seedText: '',
    voteIcons: voteIcons,
    authorLikes: null
  },

  onShareAppMessage() {
    return { title: '华农食堂 · 六大食堂菜单随手查', path: '/pages/halls/halls' };
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 3 });
    }
    this.refresh();
    /* 作者点赞：本地即时显示（含自己的票），后台拉汇总校准 */
    likes.get(AUTHOR_TARGET).then((v) => {
      if (v) this.setData({ authorLikes: v });
    });
  },

  onHide() { likes.flushNow(); },
  onUnload() { likes.flushNow(); },

  exportSeed() {
    const payload = store.exportSeed();
    const text = 'module.exports = ' + JSON.stringify(payload, null, 2) + ';\n';
    wx.setClipboardData({
      data: text,
      success: () => {
        this.setData({ seedText: text });
        wx.showToast({ title: '已复制菜单数据包', icon: 'success' });
      }
    });
  },

  tapAuthorVote(e) {
    const v = Number(e.currentTarget.dataset.v);
    const cur = this.data.authorLikes;
    const cancel = cur && cur.my === v;
    /* 再点一次同向 = 取消；反向 = 改票 */
    const next = likes.vote(AUTHOR_TARGET, cancel ? 0 : v);
    this.setData({ authorLikes: next });
    if (!cancel) {
      wx.showToast({
        title: v === 1 ? '祝你天天开心！' : '作者会更加努力的',
        icon: 'none',
        duration: 800
      });
    }
  },

  refresh() {
    const d = store.load();
    this.setData({
      shopCount: d.shops.length,
      dishCount: d.dishes.length
    });
  }
});
