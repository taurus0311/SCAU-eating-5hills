const store = require('../utils/store');

Component({
  data: {
    selected: 0,
    color: '#66706A',
    selectedColor: '#31845D',
    cartCount: 0,
    badgeBounce: false,
    noGlass: false,
    list: [
      { pagePath: '/pages/halls/halls', text: '食堂', icon: '🌿' },
      { pagePath: '/pages/cart/cart', text: '清单', icon: '🧾' },
      { pagePath: '/pages/stats/stats', text: '统计', icon: '📊' },
      { pagePath: '/pages/profile/profile', text: '我的', icon: '🙂' }
    ]
  },

  lifetimes: {
    attached() {
      this.syncGlass();
      this.syncCart();
    }
  },

  pageLifetimes: {
    show() {
      this.syncGlass();
      this.syncCart();
    }
  },

  methods: {
    cartTotal() {
      try {
        return (store.load().cart || []).reduce((s, l) => s + (l.quantity || 0), 0);
      } catch (e) {
        return 0;
      }
    },

    syncGlass() {
      let noGlass = false;
      try {
        const app = getApp();
        noGlass = !!(app && app.globalData && app.globalData.noGlass);
      } catch (e) { /* 启动早期忽略 */ }
      if (noGlass !== this.data.noGlass) this.setData({ noGlass });
    },

    syncCart() {
      const count = this.cartTotal();
      const bumpAt = (getApp() && getApp().globalData && getApp().globalData.cartBumpAt) || 0;
      const shouldBounce = bumpAt && bumpAt !== this._seenBump && count >= this.data.cartCount;
      this._seenBump = bumpAt;
      this.setData({ cartCount: count, badgeBounce: !!shouldBounce });
      if (shouldBounce) {
        if (this._bounceTimer) clearTimeout(this._bounceTimer);
        this._bounceTimer = setTimeout(() => {
          this._bounceTimer = null;
          this.setData({ badgeBounce: false });
        }, 180);
      }
    },

    switchTab(e) {
      const path = e.currentTarget.dataset.path;
      const index = Number(e.currentTarget.dataset.index);
      wx.switchTab({ url: path });
      if (this.data.selected !== index) this.setData({ selected: index });
    }
  }
});
