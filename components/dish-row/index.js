const format = require('../../utils/format');

Component({
  options: {
    pureDataPattern: /^_/,
    styleIsolation: 'apply-shared'
  },

  properties: {
    dish: { type: Object, value: {} },
    category: { type: String, value: '' },
    voteIcons: { type: Object, value: {} },
    added: { type: Boolean, value: false },
    flash: { type: Boolean, value: false }
  },

  data: {
    id: 0,
    name: '',
    description: '',
    image: '',
    inCart: 0,
    custom: false,
    likes: null,
    mark: '',
    note: '',
    price: { market: true, yen: '', int: '时价', dec: '', suffix: '' },
    nameSegs: [],
    imgFailed: false
  },

  observers: {
    dish(d) {
      this.syncDish(d);
    }
  },

  methods: {
    syncDish(d) {
      const dish = d || {};
      const priceText = dish.priceText || '时价';
      this.setData({
        id: dish.id || 0,
        name: dish.name || '',
        description: dish.description || '',
        image: dish.image || '',
        inCart: dish.inCart || 0,
        custom: !!dish.custom,
        likes: dish.likes || null,
        mark: dish.mark || '',
        note: dish.note || '',
        price: format.priceParts(priceText),
        nameSegs: [{ text: dish.name || '', hit: false, key: 'n0' }],
        imgFailed: false
      });
    },

    onImageError() {
      this.setData({ imgFailed: true });
    },

    applyLocal(patch) {
      this.setData(patch || {});
    },

    onOpen() {
      this.triggerEvent('open', { id: this.data.id });
    },

    onAdd() {
      this.triggerEvent('add', { id: this.data.id });
    },

    onVote(e) {
      this.triggerEvent('vote', {
        id: this.data.id,
        v: Number(e.currentTarget.dataset.v)
      });
    },

    onMore() {
      this.triggerEvent('more', { id: this.data.id });
    }
  }
});
