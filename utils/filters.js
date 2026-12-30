/**
 * 本地筛选：随机候选、价格区间、快捷标签。
 * 走内存索引，不依赖网络。
 */
const prefsUtil = require('./prefs');

const SPICY_RE = /辣|麻辣|香辣|麻辣烫|水煮|剁椒|泡椒|酸辣|香锅|冒菜/;
const SOUP_RE = /汤粉|汤面|米粉|米线|拉面|牛肉面|云吞|馄饨|汤粉王|粉面/;
const BREAKFAST_RE = /早餐|粥|包点|饼类|肠粉|拉肠|豆浆|油条|包子|蒸饺|米粉/;
const NIGHT_RE = /夜宵|烧烤|烤串|炸串|烤鱼|小龙虾/;
const CLOSED_RE = /已闭店|已停业|暂停营业/;
const DRINK_RE = /饮品|饮料|奶茶|果茶|甜品|糖水|双皮奶|果汁/;

function dishPrice(dish) {
  if (!dish) return 0;
  let min = dish.price || 0;
  if (Array.isArray(dish.sizes) && dish.sizes.length) {
    dish.sizes.forEach((s) => {
      if (s.price && (!min || s.price < min)) min = s.price;
    });
  }
  return min || 0;
}

function textOf(dish, shop) {
  return [dish && dish.name, dish && dish.category, dish && dish.description, shop && shop.name, shop && shop.description]
    .filter(Boolean).join(' ');
}

function matchPriceBand(price, band) {
  if (!band) return true;
  if (band === 'lt10') return price > 0 && price < 1000;
  if (band === '10to15') return price >= 1000 && price <= 1500;
  if (band === '15to25') return price > 1500 && price <= 2500;
  if (band === 'gt25') return price > 2500;
  return true;
}

function matchTag(dish, shop, tag, votes) {
  if (!tag) return true;
  /* 不看店铺简介：简介写着「米粉 · 糖水」的店，不代表每道菜都是早餐或饮品 */
  const text = textOf(dish, { name: shop && shop.name });
  const price = dishPrice(dish);
  if (tag === 'value') {
    const v = votes && votes['d:' + dish.id];
    const up = v ? (v.up || 0) : 0;
    const down = v ? (v.down || 0) : 0;
    return price > 0 && price <= 1500 && up >= down;
  }
  if (tag === 'breakfast') return BREAKFAST_RE.test(text);
  if (tag === 'night') return NIGHT_RE.test(text);
  if (tag === 'drink') return DRINK_RE.test(text);
  return true;
}

function pad(n) {
  return n < 10 ? '0' + n : '' + n;
}

function recentDishIds(logs, now, days) {
  const end = now || new Date();
  const start = new Date(end.getFullYear(), end.getMonth(), end.getDate() - ((days || 3) - 1));
  const startKey = start.getFullYear() + '-' + pad(start.getMonth() + 1) + '-' + pad(start.getDate());
  const ids = {};
  (logs || []).forEach((l) => {
    if (l && l.dishId && l.date && l.date >= startKey) ids[l.dishId] = true;
  });
  return ids;
}

function isRandomMain(dish) {
  if (!dish || !dish.price || dish.price < 300) return false;
  const cat = dish.category || '';
  if (/加料|加菜|饮品|饮料|奶茶|果茶|称重|烧烤|烤串|单点|小食|糖水|包点/.test(cat)) return false;
  const text = dish.name + ' ' + (dish.description || '');
  if (/另加|元\/串|元\/两|元\/kg|元\/50|元\/根|元\/杯|元\/块/.test(text)) return false;
  if (/^(百事可乐|百事无糖|美年达|冰红茶|七喜|可乐)$/.test(dish.name)) return false;
  return true;
}

function buildRandomPool(d, prefs, opts) {
  const options = opts || {};
  const p = prefsUtil.normalizePrefs(prefs);
  const hallFilter = options.hallId
    ? [Number(options.hallId)]
    : (p.random.hallIds || []);
  const recent = p.random.excludeRecent ? recentDishIds(options.logs, options.now, 3) : {};
  const idxHall = {};
  (d.halls || []).forEach((h) => { idxHall[h.id] = h; });
  const shopById = {};
  const shopMeta = {};
  (d.shops || []).forEach((shop) => {
    shopById[shop.id] = shop;
    if (CLOSED_RE.test(shop.name)) return;
    if (hallFilter.length && hallFilter.indexOf(shop.hallId) < 0) return;
    if (p.random.avoidBlacklist && prefsUtil.markOf(p, 'shops', shop.id) === 'ban') return;
    const hall = idxHall[shop.hallId];
    const multi = hall && Array.isArray(hall.floors) && hall.floors.length >= 2;
    shopMeta[shop.id] = {
      shop,
      hall,
      where: hall ? (multi && shop.floor ? hall.name + ' ' + shop.floor + '楼' : hall.name) : ''
    };
  });
  const pool = [];
  (d.dishes || []).forEach((dish) => {
    const shop = shopById[dish.shopId];
    const meta = shop ? shopMeta[shop.id] : null;
    if (!meta || !isRandomMain(dish)) return;
    if (p.random.avoidBlacklist && prefsUtil.markOf(p, 'dishes', dish.id) === 'ban') return;
    const price = dishPrice(dish);
    if (p.random.budgetCap && price > p.random.budgetCap) return;
    const text = textOf(dish, shop);
    if (p.random.avoidSpicy && SPICY_RE.test(text)) return;
    if (p.random.avoidSoupNoodle && SOUP_RE.test(text)) return;
    if (recent[dish.id]) return;
    pool.push({
      dishId: dish.id,
      name: dish.name,
      price,
      priceText: '',
      shopId: shop.id,
      shopName: shop.name,
      hallId: shop.hallId,
      hallName: meta.hall ? meta.hall.name : '',
      floor: shop.floor || 1,
      where: meta.where
    });
  });
  return pool;
}

function filterSearchRows(rows, shopMap, filters, votes) {
  const f = filters || {};
  return (rows || []).filter((row) => {
    const dish = row.dish || row;
    const shop = shopMap[dish.shopId] || {};
    if (f.hallId && shop.hallId !== Number(f.hallId) && row.hallId !== Number(f.hallId)) return false;
    if (!matchPriceBand(dishPrice(dish), f.priceBand)) return false;
    if (!matchTag(dish, shop, f.tag, votes)) return false;
    return true;
  });
}

module.exports = {
  dishPrice,
  matchPriceBand,
  matchTag,
  recentDishIds,
  isRandomMain,
  buildRandomPool,
  filterSearchRows
};
