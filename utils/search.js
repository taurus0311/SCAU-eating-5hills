/**
 * 菜品搜索：全量匹配后再排序、按食堂汇总。
 * 渲染分页由页面自己做（SEARCH_PAGE），这里不截断命中结果。
 * 优先使用 store 内存索引与预计算的小写菜名，避免每次搜索重建映射。
 */
let cachedSource = null;
let cachedIndex = null;

function storeApi() {
  return require('./store');
}

function indexFor(d) {
  const store = storeApi();
  if (d && store.peek && store.peek() === d) {
    return store.ensureSearchIndex ? store.ensureSearchIndex() : store.getIndex();
  }
  if (cachedSource === d && cachedIndex && cachedIndex.searchRows) return cachedIndex;
  cachedSource = d;
  cachedIndex = store.buildIndex(d || {});
  if (!cachedIndex.searchRows) {
    const shopById = cachedIndex.shopById || {};
    cachedIndex.searchRows = ((d && d.dishes) || []).map((x) => {
      const shop = shopById[x.shopId];
      return {
        dish: x,
        nameLower: String(x.name || '').toLowerCase(),
        shopId: x.shopId,
        hallId: shop ? shop.hallId : 0
      };
    });
  }
  return cachedIndex;
}

function searchDishes(d, kw, formatYuan) {
  const idx = indexFor(d);
  const hallMap = idx.hallById;
  const shopMap = idx.shopById;
  const needle = String(kw || '').toLowerCase();
  const whereOf = (shop) => {
    const hall = hallMap[shop.hallId];
    const multi = hall && Array.isArray(hall.floors) && hall.floors.length >= 2;
    return hall ? (multi && shop.floor ? hall.name + ' ' + shop.floor + '楼' : hall.name) : '';
  };
  const results = [];
  (idx.searchRows || []).forEach((row) => {
    const dish = row.dish;
    if (!dish || !dish.name) return;
    if (needle && row.nameLower.indexOf(needle) < 0 && dish.name.indexOf(kw) < 0) return;
    const shop = shopMap[dish.shopId];
    let priceText = dish.price ? formatYuan(dish.price) : '';
    if (Array.isArray(dish.sizes) && dish.sizes.length) {
      let min = dish.price || 0;
      dish.sizes.forEach((s) => { if (s.price && (!min || s.price < min)) min = s.price; });
      priceText = formatYuan(min) + (dish.sizes.length > 1 || (dish.price && dish.sizes.some((s) => s.price !== dish.price)) ? ' 起' : '');
    }
    results.push({
      key: 'd' + dish.id,
      dishId: dish.id,
      name: dish.name,
      priceText,
      shopId: dish.shopId,
      shopName: shop ? shop.name : '',
      hallId: dish.shopId && shop ? shop.hallId : 0,
      hallName: shop && hallMap[shop.hallId] ? hallMap[shop.hallId].name : '',
      where: shop ? whereOf(shop) : '',
      hallSort: shop ? ((hallMap[shop.hallId] && hallMap[shop.hallId].sort) || 0) : 0,
      floorSort: shop ? (shop.floor || 1) : 0,
      shopSort: dish.shopId
    });
  });
  results.sort((a, b) => a.hallSort - b.hallSort || a.floorSort - b.floorSort ||
    a.shopSort - b.shopSort || (a.name < b.name ? -1 : 1));
  results.forEach((x) => {
    delete x.hallSort; delete x.floorSort; delete x.shopSort;
  });
  const hallAgg = {};
  results.forEach((x) => {
    if (!hallAgg[x.hallId]) {
      hallAgg[x.hallId] = { hallId: x.hallId, hallName: x.hallName || '未知食堂', count: 0, shops: {} };
    }
    hallAgg[x.hallId].count += 1;
    hallAgg[x.hallId].shops[x.shopId] = true;
  });
  const searchHalls = Object.keys(hallAgg).map((k) => {
    const h = hallAgg[k];
    return { hallId: h.hallId, hallName: h.hallName, count: h.count, shopCount: Object.keys(h.shops).length };
  });
  return { results, searchHalls };
}

module.exports = { searchDishes };
