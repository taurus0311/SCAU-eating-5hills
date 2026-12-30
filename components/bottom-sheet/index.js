Component({
  options: {
    pureDataPattern: /^_/,
    multipleSlots: true,
    styleIsolation: 'apply-shared'
  },

  properties: {
    show: { type: Boolean, value: false },
    leaving: { type: Boolean, value: false },
    aboveTab: { type: Boolean, value: true },
    keyboardHeight: { type: Number, value: 0 },
    noGlass: { type: Boolean, value: false }
  },

  data: {
    atTop: true,
    snapSeq: 0
  },

  observers: {
    show(open) {
      if (!open && !this.data.atTop) this.setData({ atTop: true });
    }
  },

  methods: {
    noop() {},

    onMaskTap() {
      this.triggerEvent('close');
    },

    onInnerScroll(e) {
      const top = (e.detail && e.detail.scrollTop) || 0;
      const atTop = top <= 2;
      if (atTop !== this.data.atTop) this.setData({ atTop });
    },

    onWxsDismiss() {
      this.triggerEvent('close');
    },

    onWxsSnapBack() {
      if (this._snapTimer) clearTimeout(this._snapTimer);
      this._snapTimer = setTimeout(() => {
        this._snapTimer = null;
        this.setData({ snapSeq: (this.data.snapSeq || 0) + 1 });
      }, 200);
    }
  },

  lifetimes: {
    detached() {
      if (this._snapTimer) {
        clearTimeout(this._snapTimer);
        this._snapTimer = null;
      }
    }
  }
});
