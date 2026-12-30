Component({
  options: {
    pureDataPattern: /^_/,
    styleIsolation: 'apply-shared'
  },

  properties: {
    shop: { type: Object, value: {} },
    showFloor: { type: Boolean, value: false },
    votes: { type: Object, value: null },
    variant: { type: String, value: 'shop' }
  },

  data: {
    loaded: false,
    firstChar: '店',
    imgFailed: false,
    _src: ''
  },

  observers: {
    shop(s) {
      const shop = s || {};
      const src = shop.image || '';
      const patch = { firstChar: shop.name ? String(shop.name).charAt(0) : '店' };
      if (src !== this.data._src) {
        patch.loaded = false;
        patch.imgFailed = false;
        patch._src = src;
      }
      this.setData(patch);
    }
  },

  methods: {
    onLoad() {
      this.setData({ loaded: true });
    },

    onError() {
      this.setData({ loaded: true, imgFailed: true });
      this.triggerEvent('imageerror', { id: (this.data.shop && this.data.shop.id) || 0 });
    },

    onOpen() {
      const shop = this.data.shop || {};
      this.triggerEvent('open', {
        id: shop.id,
        name: shop.name,
        floor: shop.floor,
        hallId: shop.hallId
      });
    },

    onDelete() {
      const shop = this.data.shop || {};
      this.triggerEvent('delete', { id: shop.id });
    }
  }
});
