#!/usr/bin/env node
/**
 * 菜单结构与关键逻辑校验。在仓库根目录执行：npm test
 * 使用内存版 wx / 云数据库 mock，不依赖微信开发者工具。
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');

const root = path.join(__dirname, '..');
let passed = 0;
let failed = 0;

function assert(cond, msg) {
  if (cond) {
    passed += 1;
    return;
  }
  failed += 1;
  console.error('FAIL:', msg);
}

function assertEqual(actual, expected, msg) {
  assert(actual === expected, msg + ' (expected ' + expected + ', got ' + actual + ')');
}

/* ---------------- wx mock ---------------- */

const storage = {};
let storageWrites = 0;
const storageWriteBytes = {};
const storageWriteLog = [];
const cloudCalls = [];
let cloudHandler = null;

function resetStorage() {
  Object.keys(storage).forEach((k) => { delete storage[k]; });
  storageWrites = 0;
  Object.keys(storageWriteBytes).forEach((k) => { delete storageWriteBytes[k]; });
  storageWriteLog.length = 0;
}

function byteSize(value) {
  return Buffer.byteLength(JSON.stringify(value));
}

global.wx = {
  getStorageSync(key) {
    return Object.prototype.hasOwnProperty.call(storage, key) ? storage[key] : '';
  },
  setStorageSync(key, value) {
    storageWrites += 1;
    const cloned = JSON.parse(JSON.stringify(value));
    const bytes = byteSize(cloned);
    storage[key] = cloned;
    storageWriteBytes[key] = bytes;
    storageWriteLog.push({ key, bytes });
  },
  cloud: {
    init() {},
    callFunction({ data }) {
      cloudCalls.push(data);
      if (!cloudHandler) return Promise.reject({ errMsg: 'no cloud handler' });
      return Promise.resolve({ result: cloudHandler(data) });
    }
  }
};

function reload(modPath) {
  const resolved = require.resolve(modPath);
  delete require.cache[resolved];
  return require(modPath);
}

/* ---------------- seed integrity ---------------- */

function validateSeed(seed) {
  assertEqual(seed.halls.length, 6, 'seed has 6 halls');
  assert(seed.shops.length >= 180, 'seed shop count looks complete');
  assert(seed.dishes.length >= 2400, 'seed dish count looks complete');
  assert(typeof seed.version === 'number' && seed.version >= 149, 'seed version bumped for data fixes');

  const hallIds = {};
  seed.halls.forEach((h) => {
    assert(!hallIds[h.id], 'unique hall id ' + h.id);
    hallIds[h.id] = h;
    assert(Array.isArray(h.floors) && h.floors.length, 'hall floors ' + h.name);
  });

  const shopIds = {};
  seed.shops.forEach((s) => {
    assert(!shopIds[s.id], 'unique shop id ' + s.id);
    shopIds[s.id] = s;
    assert(hallIds[s.hallId], 'shop hall exists ' + s.id);
    const hall = hallIds[s.hallId];
    if (typeof s.floor === 'number') {
      assert(hall.floors.indexOf(s.floor) >= 0, 'shop floor in hall ' + s.id);
      const closed = hall.closedFloors || [];
      assert(closed.indexOf(s.floor) < 0, 'shop not on closed floor ' + s.id);
    }
    if (s.notice) assert(typeof s.notice === 'string', 'notice is string ' + s.id);
  });

  const dishIds = {};
  const namesByShop = {};
  seed.dishes.forEach((d) => {
    assert(!dishIds[d.id], 'unique dish id ' + d.id);
    dishIds[d.id] = true;
    assert(shopIds[d.shopId], 'dish shop exists ' + d.id);
    assert(typeof d.price === 'number' && d.price >= 0 && Math.floor(d.price) === d.price, 'dish price cents ' + d.id);
    assert(d.name === d.name.trim(), 'dish name trimmed ' + d.id);
    assert(!/待复核/.test(d.description || ''), 'no internal 待复核 note on dish ' + d.id);
    if (Array.isArray(d.sizes)) {
      assert(d.sizes.length > 0, 'sizes non-empty ' + d.id);
      d.sizes.forEach((sz) => {
        assert(sz && sz.name && typeof sz.price === 'number' && sz.price >= 0, 'size price ' + d.id);
      });
    }
    const key = d.shopId + '|' + d.name;
    namesByShop[key] = (namesByShop[key] || 0) + 1;
  });
  Object.keys(namesByShop).forEach((k) => {
    assert(namesByShop[k] === 1, 'no duplicate dish name in shop: ' + k);
  });

  const sized = [181, 182, 183, 184, 185, 3094, 3109];
  sized.forEach((id) => {
    const dish = seed.dishes.find((d) => d.id === id);
    assert(dish && Array.isArray(dish.sizes) && dish.sizes.length >= 2, 'deterministic sizes for dish ' + id);
  });

  assert(!fs.existsSync(path.join(root, 'data/data.json')), 'unused data/data.json removed');
}

/* ---------------- store ---------------- */

function testStore(seed) {
  resetStorage();
  const store = reload('../utils/store');
  store.resetCache();
  store.init();
  const writesAfterInit = storageWrites;
  const first = store.load();
  assertEqual(first.shops.length, seed.shops.length, 'load seeds shops');
  const writesAfterFirstLoad = storageWrites;
  store.load();
  store.load();
  assertEqual(storageWrites, writesAfterFirstLoad, 'read-only load does not rewrite menu');
  assert(writesAfterInit >= 1, 'init writes fresh data');

  const exported = store.exportSeed();
  const noticeShop = seed.shops.find((s) => s.notice);
  const exportedShop = exported.shops.find((s) => s.id === noticeShop.id);
  assertEqual(exportedShop.notice, noticeShop.notice, 'exportSeed keeps notice');
  const sized = seed.dishes.find((d) => Array.isArray(d.sizes) && d.sizes.length);
  const exportedDish = exported.dishes.find((d) => d.id === sized.id);
  assert(Array.isArray(exportedDish.sizes), 'exportSeed keeps sizes');

  const shopId = seed.shops[0].id;
  const customDishId = store.addDish(shopId, '本机试验菜', '推荐', '仅测试', 1234);
  const customShopId = store.addShop(1, '本机试验店', '仅测试', 1);
  store.changeCartQuantity(customDishId, '', 1);
  const beforeUpgrade = store.load();
  assert(beforeUpgrade.dishes.some((d) => d.id === customDishId && d.custom), 'custom dish flagged');

  const compact = wx.getStorageSync('hc_data');
  assertEqual(compact.format, 2, 'runtime storage uses compact user format');
  assert(!compact.shops && !compact.dishes, 'compact storage does not persist bundled menu');
  assert(Array.isArray(compact.customShops) && compact.customShops.some((s) => s.id === customShopId), 'custom shop persisted separately');
  assert(Array.isArray(compact.customDishes) && compact.customDishes.some((d) => d.id === customDishId), 'custom dish persisted separately');

  // 模拟数据包升级：把存储里的 seedVersion 改旧，清掉内存 cache 后再 load
  const stored = wx.getStorageSync('hc_data');
  stored.seedVersion = seed.version - 1;
  stored.cart = (stored.cart || []).concat([{
    dishId: seed.dishes[0].id,
    shopId: seed.dishes[0].shopId,
    shopName: '旧店名',
    dishName: '旧菜名',
    price: 1,
    quantity: 1,
    note: '',
    size: ''
  }]);
  wx.setStorageSync('hc_data', stored);
  store.resetCache();
  const upgraded = store.load();
  assert(upgraded.dishes.some((d) => d.id === customDishId), 'custom dish survives seed upgrade');
  assert(upgraded.shops.some((s) => s.id === customShopId), 'custom shop survives seed upgrade');
  assert(upgraded.cart.some((l) => l.dishId === customDishId), 'cart keeps custom dish');
  const seedLine = upgraded.cart.find((l) => l.dishId === seed.dishes[0].id);
  assert(seedLine && seedLine.dishName === seed.dishes[0].name, 'cart snapshot refreshes dish name');
  assert(seedLine.price === seed.dishes[0].price, 'cart snapshot refreshes price');

  // 残缺存储：有 halls 但没有 shops/dishes/cart
  wx.setStorageSync('hc_data', { halls: seed.halls, seedVersion: seed.version });
  store.resetCache();
  const repaired = store.load();
  assert(Array.isArray(repaired.shops) && repaired.shops.length, 'missing shops repaired');
  assert(Array.isArray(repaired.dishes) && repaired.dishes.length, 'missing dishes repaired');
  assert(Array.isArray(repaired.cart), 'missing cart repaired');

  // 统计：打勾、评分、取消、再打勾不应重复
  store.resetCache();
  resetStorage();
  store.init();
  const dish = store.load().dishes.find((d) => d.price > 0);
  store.changeCartQuantity(dish.id, '', 1);
  store.toggleCartDone(dish.id, '', '');
  const logs1 = store.loadEatLogs();
  assertEqual(logs1.length, 1, 'first check writes one eat log');
  store.rateEatLog(logs1[0].id, 5);
  store.toggleCartDone(dish.id, '', '');
  assertEqual(store.loadEatLogs().length, 0, 'uncheck removes rated eat log');
  store.toggleCartDone(dish.id, '', '');
  assertEqual(store.loadEatLogs().length, 1, 're-check writes a single eat log');
}

/* ---------------- search ---------------- */

function testSearch(seed) {
  const { searchDishes } = require('../utils/search');
  const formatYuan = (cents) => '¥' + (cents / 100).toFixed(2);
  ['肉', '饭'].forEach((kw) => {
    const found = searchDishes(seed, kw, formatYuan);
    const hallIds = {};
    found.searchHalls.forEach((h) => { hallIds[h.hallId] = h.count; });
    const actual = seed.dishes.filter((d) => d.name.indexOf(kw) >= 0).length;
    assertEqual(found.results.length, actual, 'search ' + kw + ' keeps all matches');
    assert(found.results.length > 500, 'search ' + kw + ' exceeds old 500 cap');
    assert(hallIds[5] > 0, 'search ' + kw + ' still includes 稻香园');
    assert(hallIds[6] > 0, 'search ' + kw + ' still includes 绿榕园');
    const grouped = found.searchHalls.reduce((s, h) => s + h.count, 0);
    assertEqual(grouped, found.results.length, 'search ' + kw + ' hall grouping covers every match');
    assert(found.searchHalls.length >= 5, 'search ' + kw + ' still spans multiple halls');
  });
}

function testIndexes(seed) {
  resetStorage();
  const store = reload('../utils/store');
  store.resetCache();
  store.init();
  const d = store.load();
  const shop = seed.shops[0];
  assertEqual(store.shopById(shop.id).name, shop.name, 'shopById hits seed shop');
  const dishes = store.dishesOfShop(shop.id);
  const expected = seed.dishes.filter((x) => x.shopId === shop.id).length;
  assertEqual(dishes.length, expected, 'dishesOfShop returns indexed dishes');
  assertEqual(store.dishCountOfShop(shop.id), expected, 'dishCountOfShop matches');
  const dish = dishes[0];
  assertEqual(store.dishById(dish.id).name, dish.name, 'dishById hits seed dish');
  const hallShops = store.shopsOfHall(shop.hallId);
  assert(hallShops.some((s) => s.id === shop.id), 'shopsOfHall includes shop');
  const customId = store.addDish(shop.id, '索引试验菜', '推荐', '', 900);
  assertEqual(store.dishById(customId).name, '索引试验菜', 'index rebuilds after custom dish');
  assertEqual(store.dishCountOfShop(shop.id), expected + 1, 'dish count updates after mutation');
  assert(!store.deleteShop(shop.id) && store.shopById(shop.id), 'official shop cannot be deleted');
  const customShopId = store.addShop(shop.hallId, '索引试验店', '', 1);
  assert(store.deleteShop(customShopId) && !store.shopById(customShopId), 'deleted custom shop leaves index');
}

function testStorageMigration(seed) {
  resetStorage();
  const store = reload('../utils/store');
  store.resetCache();

  const customShopId = 90001;
  const customDishId = 90002;
  const cartDish = seed.dishes.find((d) => d.price > 0);
  const legacy = {
    halls: seed.halls,
    shops: seed.shops.concat([{
      id: customShopId, hallId: 1, name: '迁移试验店', description: '旧存储',
      imageId: null, floor: 1, custom: true
    }]),
    dishes: seed.dishes.concat([{
      id: customDishId, shopId: customShopId, name: '迁移试验菜', category: '推荐',
      description: '', price: 1500, imageId: null, custom: true
    }]),
    seedVersion: seed.version,
    cart: [{
      dishId: cartDish.id,
      shopId: cartDish.shopId,
      shopName: '旧店名',
      dishName: '旧菜名',
      price: 1,
      quantity: 2,
      note: '',
      size: '',
      done: true,
      eatLogId: 12345
    }, {
      dishId: customDishId,
      shopId: customShopId,
      shopName: '迁移试验店',
      dishName: '迁移试验菜',
      price: 1500,
      quantity: 1,
      note: '',
      size: ''
    }],
    orders: [{
      id: 1, createdAt: 1, total: 1500, count: 1,
      lines: [{ shopId: customShopId, shopName: '迁移试验店', dishId: customDishId, dishName: '迁移试验菜', price: 1500, quantity: 1, note: '' }]
    }]
  };
  wx.setStorageSync('hc_eatlog', [{
    id: 12345, date: '2026-12-01', ts: 1, dishId: cartDish.id, name: cartDish.name,
    note: '', size: '', shopName: '店', hallName: '荷园', priceCents: cartDish.price, rating: 4
  }]);
  wx.setStorageSync('hc_data', legacy);
  store.resetCache();
  const migrated = store.load();
  assert(migrated.shops.some((s) => s.id === customShopId), 'legacy custom shop survives migration');
  assert(migrated.dishes.some((d) => d.id === customDishId), 'legacy custom dish survives migration');
  assertEqual(migrated.cart.length, 2, 'legacy cart survives migration');
  assert(migrated.cart.some((l) => l.dishId === cartDish.id && l.done && l.eatLogId === 12345), 'legacy cart done/eatLogId kept');
  assertEqual(migrated.orders.length, 1, 'legacy orders survive migration');
  assertEqual(store.loadEatLogs()[0].rating, 4, 'eat logs untouched by storage migration');
  const compact = wx.getStorageSync('hc_data');
  assertEqual(compact.format, 2, 'legacy monolithic storage rewritten to compact format');
  assert(!compact.shops && !compact.dishes, 'migrated storage drops bundled menu arrays');
  const exported = store.exportSeed();
  assert(exported.shops.some((s) => s.id === customShopId), 'exportSeed includes migrated custom shop');
  assert(exported.dishes.some((d) => d.id === customDishId), 'exportSeed includes migrated custom dish');
  assertEqual(exported.shops.length, migrated.shops.length, 'exportSeed shop count matches assembled menu');
  assertEqual(exported.dishes.length, migrated.dishes.length, 'exportSeed dish count matches assembled menu');
}

function testSearchPagination(seed) {
  const { searchDishes } = require('../utils/search');
  const formatYuan = (cents) => '¥' + (cents / 100).toFixed(2);
  const found = searchDishes(seed, '肉', formatYuan);
  const PAGE = 40;
  found.searchHalls.forEach((hall) => {
    const hallResults = found.results.filter((x) => x.hallId === hall.hallId);
    assertEqual(hallResults.length, hall.count, 'hall ' + hall.hallName + ' count matches filtered results');
    let rendered = hallResults.slice(0, PAGE);
    while (rendered.length < hallResults.length) {
      rendered = rendered.concat(hallResults.slice(rendered.length, rendered.length + PAGE));
    }
    assertEqual(rendered.length, hallResults.length, 'paginating hall ' + hall.hallName + ' still yields every match');
  });
  assert(found.results.length > 500, 'pagination test still sees untruncated 肉 matches');
}

function bench(fn, n) {
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < n; i++) fn();
  const t1 = process.hrtime.bigint();
  return Number(t1 - t0) / 1e6 / n;
}

function testLocalFeatures(seed) {
  const prefsUtil = require('../utils/prefs');
  const filters = require('../utils/filters');
  const share = require('../utils/share');
  const stats = require('../utils/stats');

  resetStorage();
  const store = reload('../utils/store');
  store.resetCache();
  store.init();
  store.load();
  const shop = seed.shops[0];
  const dish = seed.dishes.find((d) => d.shopId === shop.id && d.price > 0);
  let prefs = store.getPrefs();
  prefs = prefsUtil.toggleMark(prefs, 'shops', shop.id, 'fav');
  prefs = prefsUtil.toggleMark(prefs, 'dishes', dish.id, 'ban');
  prefs = prefsUtil.setNote(prefs, 'dishes', dish.id, '微辣就很辣，而且这句话会被截断到六十字以内吗？再补一些字确认上限');
  prefs.random.budgetCap = 1500;
  prefs.budget.monthCents = 60000;
  store.savePrefs(prefs);
  store.resetCache();
  const kept = store.getPrefs();
  assertEqual(prefsUtil.markOf(kept, 'shops', shop.id), 'fav', 'favorite shop survives reload');
  assertEqual(prefsUtil.markOf(kept, 'dishes', dish.id), 'ban', 'blacklist dish survives reload');
  assert(kept.notes.dishes[String(dish.id)].length <= 60, 'private note is capped at 60 chars');
  assertEqual(kept.budget.monthCents, 60000, 'month budget survives reload');

  const stored = wx.getStorageSync('hc_data');
  stored.seedVersion = seed.version - 1;
  wx.setStorageSync('hc_data', stored);
  store.resetCache();
  store.load();
  const afterUpgrade = store.getPrefs();
  assertEqual(prefsUtil.markOf(afterUpgrade, 'shops', shop.id), 'fav', 'favorite survives seed upgrade');
  assertEqual(afterUpgrade.random.budgetCap, 1500, 'randomizer prefs survive seed upgrade');

  const spicy = { id: 1, shopId: 1, name: '麻辣香锅', category: '香锅', description: '', price: 1800 };
  const soup = { id: 2, shopId: 1, name: '牛肉汤粉', category: '汤粉', description: '', price: 1200 };
  const mild = { id: 3, shopId: 1, name: '番茄炒蛋饭', category: '盖浇饭', description: '', price: 1400 };
  const d = {
    halls: [{ id: 1, name: '荷园', floors: [1] }],
    shops: [{ id: 1, hallId: 1, name: '测试店', floor: 1 }],
    dishes: [spicy, soup, mild]
  };
  const randomPrefs = prefsUtil.defaultPrefs();
  randomPrefs.random.budgetCap = 1500;
  randomPrefs.random.avoidSpicy = true;
  randomPrefs.random.avoidSoupNoodle = true;
  const pool = filters.buildRandomPool(d, randomPrefs, { now: new Date(2026, 11, 29), logs: [] });
  assertEqual(pool.length, 1, 'randomizer keeps only dishes matching budget and avoid filters');
  assertEqual(pool[0].dishId, 3, 'randomizer remaining dish is the mild rice');
  const recentPool = filters.buildRandomPool(d, Object.assign(prefsUtil.defaultPrefs(), {
    random: Object.assign(prefsUtil.defaultPrefs().random, { excludeRecent: true })
  }), {
    now: new Date(2026, 11, 29),
    logs: [{ dishId: 3, date: '2026-12-28' }]
  });
  assert(!recentPool.some((x) => x.dishId === 3), 'randomizer excludes dishes eaten in last 3 days');

  assert(filters.matchPriceBand(900, 'lt10'), 'price band lt10');
  assert(!filters.matchPriceBand(1600, '10to15'), 'price band 10-15 excludes 16 yuan');
  assert(filters.matchTag({ id: 9, name: '皮蛋瘦肉粥', category: '粥', price: 800 }, { name: '粥店' }, 'breakfast'), 'breakfast tag matches congee');
  assert(filters.matchTag({ id: 10, name: '烤羊肉串', category: '烧烤', price: 300 }, { name: '烧烤' }, 'night'), 'night tag matches bbq');
  const rows = filters.filterSearchRows(
    [{ dishId: 3, shopId: 1, dish: mild }, { dishId: 1, shopId: 1, dish: spicy }],
    { 1: { id: 1, hallId: 1, name: '测试店' } },
    { priceBand: '10to15' }
  );
  assertEqual(rows.length, 1, 'price filter keeps only matching dishes');

  const budget = stats.buildBudgetView('month', 20000, { monthCents: 60000, weekCents: 0 }, new Date(2026, 11, 29), 2026, 12);
  assert(budget.enabled, 'budget view enabled when cap set');
  assertEqual(budget.remainCents, 40000, 'budget remaining is cap minus spent');
  assertEqual(budget.remainDays, 3, 'December 29 has 3 days left including today');
  assertEqual(budget.dailyText, '¥133.33', 'daily allowance is remaining divided by remaining days');
  const over = stats.buildBudgetView('week', 20000, { monthCents: 0, weekCents: 15000 }, new Date(2026, 11, 29), 2026, 12);
  assertEqual(over.state, 'over', 'over-budget state when spent exceeds cap');
  assertEqual(over.dailyText, '¥0.00', 'over-budget daily allowance does not go negative');
  const zeroBudget = stats.buildBudgetView('month', 1000, { monthCents: 0, weekCents: 0 }, new Date(2026, 11, 29), 2026, 12);
  assert(!zeroBudget.enabled, 'budget of 0 stays disabled');
  const monthEnd = stats.buildBudgetView('month', 10000, { monthCents: 60000, weekCents: 0 }, new Date(2026, 11, 31), 2026, 12);
  assertEqual(monthEnd.remainDays, 1, 'month-end remaining days includes today only');

  assertEqual(
    share.shopSharePath(12, 34),
    '/pages/shop/shop?id=12&dishId=34',
    'share path deep-links shop and dish'
  );
  const title = share.mealShareTitle({ hallName: '芷园', floor: 2, shopName: '某档口', dishName: '招牌饭', priceCents: 1400 });
  assert(title.indexOf('约饭吗？去吃【芷园 · 二楼 · 某档口】招牌饭 ¥14') >= 0, 'share title includes canteen floor shop dish price');
}

async function testCloudFeatures(seed) {
  const feedback = require('../utils/feedback');
  const schema = require('../utils/menuSchema');
  const prefsUtil = require('../utils/prefs');

  const valid = feedback.validateFeedback({
    type: '价格有误/涨价',
    shopId: 1,
    shopName: '潮汕汤粉王',
    dishId: 1,
    dishName: '牛肉汤粉',
    suggestedPrice: 1400,
    detail: '现场已涨到 14 元'
  });
  assert(valid.ok, 'valid price feedback accepted');
  assert(!feedback.validateFeedback({ type: '未知', shopId: 1, shopName: '店', detail: 'x' }).ok, 'invalid feedback type rejected');
  assert(!feedback.validateFeedback({ type: '其他信息纠错', shopId: 1, shopName: '店', detail: '' }).ok, 'missing detail rejected');
  assert(!feedback.validateFeedback({
    type: '其他信息纠错', shopId: 1, shopName: '店', detail: new Array(202).join('a')
  }).ok, 'detail longer than 200 rejected');
  assert(!feedback.validateFeedback({
    type: '价格有误/涨价', shopId: 1, shopName: '店', dishName: '汤粉', suggestedPrice: 12.5, detail: '涨价'
  }).ok, 'non-integer fen price rejected');

  assert(schema.validateMenu(seed).ok, 'bundled seed passes schema validation');
  assert(!schema.validateMenu({ version: 1, halls: [], shops: [], dishes: [] }).ok, 'empty remote menu rejected');
  assert(!schema.validateMenu({ version: 2, halls: seed.halls, shops: seed.shops, dishes: [{ id: 1, name: 'x' }] }).ok, 'dish missing shopId/price rejected');
  const newer = Object.assign({}, seed, { version: seed.version + 1 });
  assertEqual(schema.pickActiveMenu(seed, newer).source, 'remote', 'newer remote menu wins');
  assertEqual(schema.pickActiveMenu(seed, seed).source, 'bundled', 'equal remote version keeps bundled seed');
  assertEqual(schema.pickActiveMenu(seed, { version: 1 }).source, 'bundled', 'corrupt remote payload keeps bundled seed');

  resetStorage();
  const store = reload('../utils/store');
  store.resetCache();
  store.init();
  const shopId = seed.shops[0].id;
  const customDishId = store.addDish(shopId, '热更新保留菜', '推荐', '', 1100);
  store.changeCartQuantity(customDishId, '', 1);
  store.placeOrder();
  store.changeCartQuantity(customDishId, '', 1);
  store.changeCartQuantity(seed.dishes[0].id, '', 1);
  let prefs = store.getPrefs();
  prefs = prefsUtil.toggleMark(prefs, 'dishes', customDishId, 'fav');
  prefs = prefsUtil.setNote(prefs, 'dishes', customDishId, '热更新后备注还在');
  prefs.budget.monthCents = 50000;
  store.savePrefs(prefs);

  const remote = {
    version: seed.version + 3,
    halls: seed.halls,
    shops: seed.shops,
    dishes: seed.dishes.map((d, i) => (i === 0 ? Object.assign({}, d, { price: d.price + 100, name: d.name }) : d))
  };
  const applied = store.applyRemoteMenu(remote);
  assert(applied.ok && applied.applied, 'valid newer remote menu is applied');
  assertEqual(store.menuInfo().source, 'remote', 'menu source becomes remote');
  assertEqual(store.menuInfo().version, seed.version + 3, 'active version follows remote');
  const after = store.load();
  assert(after.dishes.some((d) => d.id === customDishId && d.custom), 'custom dish survives hot update');
  assert(after.cart.some((l) => l.dishId === customDishId), 'cart keeps custom dish after hot update');
  const seedLine = after.cart.find((l) => l.dishId === seed.dishes[0].id);
  assert(seedLine, 'cart keeps seed dish after hot update');
  assertEqual(seedLine.price, seed.dishes[0].price + 100, 'cart snapshot refreshes after hot update');
  assertEqual(prefsUtil.markOf(store.getPrefs(), 'dishes', customDishId), 'fav', 'favorites survive hot update');
  assertEqual(prefsUtil.noteOf(store.getPrefs(), 'dishes', customDishId), '热更新后备注还在', 'notes survive hot update');
  assertEqual(store.getPrefs().budget.monthCents, 50000, 'budget survives hot update');
  assertEqual(store.load().orders.length, 1, 'orders survive hot update');

  const rejected = store.applyRemoteMenu({ version: seed.version + 4, halls: [], shops: [], dishes: [] });
  assert(!rejected.ok, 'corrupt remote menu is rejected');
  assertEqual(store.menuInfo().version, seed.version + 3, 'failed hot update keeps previous active menu');

  const stale = store.applyRemoteMenu(Object.assign({}, seed, { version: seed.version }));
  assert(stale.ok && !stale.applied, 'remote version not newer than bundled is ignored');

  wx.setStorageSync('hc_remote_menu', Object.assign({}, seed, { version: seed.version }));
  store.resetCache();
  store.load();
  assertEqual(store.menuInfo().source, 'bundled', 'bundled seed wins when remote version is not newer');
  assert(store.load().dishes.some((d) => d.id === customDishId && d.custom), 'custom dish survives bundled menu winning again');

  wx.setStorageSync('hc_data', 'broken');
  store.resetCache();
  const recovered = store.load();
  assert(Array.isArray(recovered.shops) && recovered.shops.length, 'corrupt storage recovers bundled shops');
  assert(Array.isArray(recovered.cart), 'corrupt storage recovers empty cart');
}

async function testFeedbackCloud() {
  const db = createMemoryDb();
  let openid = 'openid-feedback-1';
  const sdk = {
    DYNAMIC_CURRENT_ENV: 'test',
    init() {},
    database() { return db; },
    getWXContext() { return { OPENID: openid }; }
  };
  const orig = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'wx-server-sdk') return sdk;
    return orig.apply(this, arguments);
  };
  let feedbackFn;
  try {
    feedbackFn = reload('../cloudfunctions/feedback/index');
  } finally {
    Module._load = orig;
  }

  const payload = {
    action: 'submit',
    openid: 'forged-user',
    type: '价格有误/涨价',
    hallId: 1,
    shopId: 1,
    shopName: '潮汕汤粉王',
    dishId: 1,
    dishName: '牛肉汤粉',
    suggestedPrice: 1400,
    detail: '现场已涨到 14 元',
    menuVersion: 149
  };
  const first = await feedbackFn.main(payload);
  assert(first.ok, 'feedback accepts valid OPENID submission');
  assertEqual(db.tables.menu_feedback[0].openid, 'openid-feedback-1', 'feedback stores OPENID and ignores client openid');
  assertEqual(db.tables.menu_feedback[0].status, 'pending', 'feedback records start as pending');

  const cooldown = await feedbackFn.main(payload);
  assert(!cooldown.ok, 'feedback cooldown rejects immediate resubmit');

  const invalid = await feedbackFn.main(Object.assign({}, payload, { type: '未知类型', detail: 'x' }));
  assert(!invalid.ok, 'feedback rejects invalid type');

  openid = '';
  const noAuth = await feedbackFn.main(payload);
  assert(!noAuth.ok, 'feedback rejects missing OPENID');
}

function testStatsHelpers() {
  const stats = require('../utils/stats');
  const now = new Date(2026, 11, 29); // 周二
  const empty = stats.buildStatsView([], { range: 'month', year: 2026, month: 12, now });
  assert(empty.empty && !empty.hasAny, 'empty logs produce empty stats');
  assertEqual(empty.kpis.times, 0, 'empty times is 0');
  assertEqual(empty.kpis.spendText, '¥0.00', 'empty spend stays formatted');
  assertEqual(empty.kpis.avgMealText, '—', 'empty average is not NaN');
  assertEqual(empty.halls.length, 0, 'empty halls');
  assertEqual(empty.dishes.length, 0, 'empty dishes');

  const one = stats.buildStatsView([{
    id: 1, date: '2026-12-29', ts: 1, name: '猪脚饭', shopName: '烧腊', hallName: '荷园', priceCents: 1800, rating: 5
  }], { range: 'month', year: 2026, month: 12, now });
  assert(!one.empty && one.hasAny, 'single record is not empty');
  assertEqual(one.kpis.times, 1, 'single record count');
  assertEqual(one.kpis.spendText, '¥18.00', 'single record spend');
  assertEqual(one.kpis.avgMealText, '¥18.00', 'single record average meal');
  assertEqual(one.kpis.topHall, '荷园', 'single record top hall');
  assertEqual(one.halls[0].pct, 100, 'single hall is 100 percent');
  assertEqual(one.dishes[0].name, '猪脚饭', 'single record top dish');
  assertEqual(one.days.length, 1, 'single record keeps day group');
  assertEqual(one.days[0].items[0].stars[4].n, 5, 'rating stars expose stable numeric keys');
  assert(one.days[0].items[0].stars[4].on, 'five-star rating lights the last star');

  const logs = [
    { id: 1, date: '2026-12-29', ts: 3, name: '猪脚饭', shopName: '烧腊', hallName: '荷园', priceCents: 1800, rating: 5 },
    { id: 2, date: '2026-12-28', ts: 2, name: '猪脚饭', shopName: '烧腊', hallName: '荷园', priceCents: 1800, rating: 0 },
    { id: 3, date: '2026-12-22', ts: 1, name: '牛肉面', shopName: '汤粉', hallName: '西园', priceCents: 1600, rating: 4 },
    { id: 4, date: '2026-11-30', ts: 0, name: '云吞面', shopName: '云吞', hallName: '芷园', priceCents: 1400, rating: 3 }
  ];
  const week = stats.buildStatsView(logs, { range: 'week', now });
  assertEqual(week.kpis.times, 2, 'week range keeps only current week');
  assertEqual(week.kpis.spendText, '¥36.00', 'week spend sums current week');
  assert(week.kpis.hint.indexOf('上周') >= 0, 'week hint compares previous week');
  assertEqual(week.trend.length, 7, 'week trend has 7 daily bars');
  assert(week.trend.some((b) => b.peak), 'week trend highlights peak day');

  const month = stats.buildStatsView(logs, { range: 'month', year: 2026, month: 12, now });
  assertEqual(month.kpis.times, 3, 'month range excludes previous month');
  assertEqual(month.halls.length, 2, 'month hall distribution has two canteens');
  const hallPct = month.halls.reduce((s, h) => s + h.pct, 0);
  assert(Math.abs(hallPct - 100) < 0.2, 'hall spend percentages add up to 100');
  assertEqual(month.kpis.topHall, '荷园', 'most visited hall is 荷园');
  assertEqual(month.shops[0].name, '烧腊', 'top shop ranks by visit count');
  assertEqual(month.dishes[0].count, 2, 'top dish counts repeats');
  assert(month.kpis.hint.indexOf('上月') >= 0, 'month hint compares previous month');
  assertEqual(month.trend.length, 31, 'December trend has 31 day bars');

  const all = stats.buildStatsView(logs, { range: 'all', now });
  assertEqual(all.kpis.times, 4, 'all range keeps every record');
  assertEqual(all.kpis.spendText, '¥66.00', 'all range spend');
  assert(all.trend.length >= 2, 'all range builds monthly trend');
  assertEqual(all.days.length, 4, 'all range keeps every day group');
}

function testPerf(seed) {
  resetStorage();
  const store = reload('../utils/store');
  store.resetCache();
  store.init();
  store.load();

  const loaded = store.load();
  const beforeBytes = byteSize({
    halls: loaded.halls,
    shops: loaded.shops,
    dishes: loaded.dishes,
    seedVersion: loaded.seedVersion,
    cart: loaded.cart,
    orders: loaded.orders
  });
  const dish = loaded.dishes.find((d) => d.price > 0);

  store.changeCartQuantity(dish.id, '', 1);
  const addBytes = storageWriteBytes.hc_data;
  store.toggleCartDone(dish.id, '', '');
  const tickBytes = storageWriteBytes.hc_data;
  const tickLogBytes = storageWriteBytes.hc_eatlog;
  const logs = store.loadEatLogs();
  store.rateEatLog(logs[0].id, 5);
  const rateBytes = storageWriteBytes.hc_eatlog;

  assert(addBytes < beforeBytes / 10, 'add-to-list write is far smaller than monolithic menu');
  assert(tickBytes < beforeBytes / 10, 'tick write is far smaller than monolithic menu');
  assert(addBytes < 20000, 'add-to-list compact write stays small');
  const prefsUtil = require('../utils/prefs');
  store.savePrefs(prefsUtil.toggleMark(store.getPrefs(), 'dishes', dish.id, 'fav'));
  assert(storageWriteBytes.hc_data < 20000, 'favorite write stays on compact user storage');
  const budgetPrefs = store.getPrefs();
  budgetPrefs.budget.monthCents = 60000;
  store.savePrefs(budgetPrefs);
  assert(storageWriteBytes.hc_data < 20000, 'budget write stays on compact user storage');
  assert(!storageWriteLog.some((w) => w.key === 'hc_data' && w.bytes > 20000), 'routine writes never persist the full menu seed');

  const { searchDishes } = require('../utils/search');
  const format = require('../utils/format');
  const d = store.load();
  const searchMs = bench(() => searchDishes(d, '肉', format.yuan), 30);
  const found = searchDishes(d, '肉', format.yuan);
  const hallPayload = byteSize({ searchHalls: found.searchHalls, total: found.results.length, results: [] });
  const firstPage = byteSize(found.results.slice(0, 40));
  const fullPage = byteSize(found.results);
  assert(firstPage < fullPage / 5, 'first search page payload is much smaller than dumping every match');

  const idx = store.getIndex();
  const lookupMs = bench(() => {
    idx.shopById[seed.shops[10].id];
    idx.dishesByShopId[seed.shops[10].id];
    idx.dishCountByShop[seed.shops[10].id];
  }, 200);
  const scanMs = bench(() => {
    seed.shops.find((s) => s.id === seed.shops[10].id);
    seed.dishes.filter((x) => x.shopId === seed.shops[10].id);
  }, 200);

  console.log('perf before/after:');
  console.log('  storage write bytes add-to-list: ' + beforeBytes + ' -> ' + addBytes);
  console.log('  storage write bytes tick item:   ' + beforeBytes + ' -> ' + tickBytes + ' (+ eatlog ' + tickLogBytes + ')');
  console.log('  storage write bytes rate:        eatlog ' + rateBytes + ' (menu storage untouched)');
  console.log('  search 肉 latency ms:            ' + searchMs.toFixed(3));
  console.log('  search setData payload bytes:    halls ' + hallPayload + ', first page ' + firstPage + ', all matches ' + fullPage);
  console.log('  indexed lookup vs scan ms:       ' + lookupMs.toFixed(4) + ' vs ' + scanMs.toFixed(4));

  const fattestShopId = Object.keys(idx.dishCountByShop).sort((a, b) => idx.dishCountByShop[b] - idx.dishCountByShop[a])[0];
  const fattestDishes = idx.dishesByShopId[fattestShopId] || [];
  const rawShopPayload = byteSize(fattestDishes);
  const projectedShopPayload = byteSize(fattestDishes.map((x) => ({
    id: x.id, name: x.name, description: x.description || '', priceText: '', image: '', inCart: 0, likes: null
  })));
  console.log('  shop setData dish payload bytes: raw ' + rawShopPayload + ' -> projected ' + projectedShopPayload +
    ' (shop ' + fattestShopId + ', ' + fattestDishes.length + ' dishes)');
}

/* ---------------- likes client ---------------- */

async function testLikes() {
  resetStorage();
  cloudCalls.length = 0;
  let summary = { 's:1': { up: 3, down: 0 } };
  cloudHandler = (data) => {
    if (data.action === 'summary') return { ok: true, summary };
    if (data.action === 'vote') {
      (data.votes || []).forEach((v) => {
        if (!summary[v.target]) summary[v.target] = { up: 0, down: 0 };
        if (v.value === 1) summary[v.target].up += 1;
        if (v.value === -1) summary[v.target].down += 1;
      });
      return { ok: true };
    }
    return { ok: false, error: 'unknown' };
  };

  const likes = reload('../utils/likes');
  likes.resetForTest();
  const first = await likes.all();
  assertEqual(first['s:1'].up, 3, 'initial summary');

  const voted = likes.vote('s:1', 1);
  assertEqual(voted.up, 4, 'local vote increments once');
  const afterVote = await likes.all();
  assertEqual(afterVote['s:1'].up, 4, 'all() does not double-count local vote');

  await likes.flushNow();
  const voteCalls = cloudCalls.filter((c) => c.action === 'vote');
  assert(voteCalls.length >= 1, 'flush sends vote');
  assert(!voteCalls[0].voter, 'client no longer sends voter identity');
  assert(voteCalls[0].votes.length <= likes.MAX_BATCH, 'flush batch within cloud limit');

  const afterFlush = await likes.all();
  assertEqual(afterFlush['s:1'].up, 4, 'after flush count stays 4');

  // 缓存过期后应重新拉取，而不是卡在已完成的 _fetching 上
  const cached = wx.getStorageSync('hc_likes_summary');
  cached.fetchedAt = Date.now() - 25 * 60 * 60 * 1000;
  wx.setStorageSync('hc_likes_summary', cached);
  likes.resetForTest();
  summary = { 's:1': { up: 9, down: 1 } };
  const refreshed = await likes.all();
  assertEqual(refreshed['s:1'].up, 9, 'expired cache refetches instead of sticking on old promise');
  const again = await likes.get('s:1');
  assertEqual(again.up, 9, 'get() also sees refreshed totals');
}

/* ---------------- likes cloud function ---------------- */

function createMemoryDb() {
  const tables = { votes: [], vote_counts: [] };
  let seq = 1;
  function coll(name) {
    if (!tables[name]) tables[name] = [];
    const api = {
      where(query) {
        const matched = () => tables[name].filter((doc) => Object.keys(query).every((k) => doc[k] === query[k]));
        return {
          limit() { return this; },
          async get() { return { data: matched().map((d) => Object.assign({}, d)) }; }
        };
      },
      doc(id) {
        let fields = null;
        const api = {
          field(spec) {
            fields = spec || null;
            return api;
          },
          async get() {
            const doc = tables[name].find((d) => d._id === id);
            if (!doc) return { data: null };
            if (!fields) return { data: Object.assign({}, doc) };
            const slim = { _id: doc._id };
            Object.keys(fields).forEach((k) => {
              if (fields[k] && doc[k] !== undefined) slim[k] = doc[k];
            });
            return { data: slim };
          },
          async update({ data }) {
            const doc = tables[name].find((d) => d._id === id);
            if (!doc) throw new Error('not found');
            Object.keys(data).forEach((k) => {
              if (data[k] && data[k].__inc) doc[k] = (doc[k] || 0) + data[k].__inc;
              else doc[k] = data[k];
            });
          },
          async set({ data }) {
            const i = tables[name].findIndex((d) => d._id === id);
            const row = Object.assign({ _id: id }, data);
            if (i >= 0) tables[name][i] = row; else tables[name].push(row);
          },
          async remove() {
            tables[name] = tables[name].filter((d) => d._id !== id);
          }
        };
        return api;
      },
      async add({ data }) {
        const _id = 'id' + (seq++);
        tables[name].push(Object.assign({ _id }, data));
        return { _id };
      },
      skip() { return this; },
      limit() { return this; },
      async get() { return { data: tables[name].map((d) => Object.assign({}, d)) }; }
    };
    return api;
  }
  return {
    tables,
    command: { inc(n) { return { __inc: n }; } },
    collection: coll,
    async runTransaction(fn) { return fn({ collection: coll }); }
  };
}

async function testCloudFunction() {
  const db = createMemoryDb();
  const sdk = {
    DYNAMIC_CURRENT_ENV: 'test',
    init() {},
    database() { return db; },
    getWXContext() { return { OPENID: 'openid-user-1' }; }
  };
  const orig = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'wx-server-sdk') return sdk;
    return orig.apply(this, arguments);
  };
  let likesFn;
  try {
    likesFn = reload('../cloudfunctions/likes/index');
  } finally {
    Module._load = orig;
  }

  const forged = await likesFn.main({
    action: 'vote',
    voter: 'v' + 'ab'.repeat(12),
    votes: [{ target: 's:1', value: 1 }]
  });
  assert(forged.ok, 'vote accepts OPENID user');
  assertEqual(db.tables.votes[0].voter, 'openid-user-1', 'cloud function stores OPENID, ignores client voter');
  assert(db.tables.votes[0]._id && db.tables.votes[0]._id[0] === 'v', 'vote doc uses stable custom id');

  const again = await likesFn.main({
    action: 'vote',
    voter: 'v' + 'cd'.repeat(12),
    votes: [{ target: 's:1', value: 1 }]
  });
  assert(again.ok, 'same OPENID can update vote');
  assertEqual(db.tables.votes.length, 1, 'same OPENID does not create a second voter row');
  const summary = await likesFn.main({ action: 'summary' });
  assertEqual(summary.summary['s:1'].up, 1, 'repeat same vote does not double count');

  const tooMany = [];
  for (let i = 0; i < 51; i++) tooMany.push({ target: 's:' + (i + 1), value: 1 });
  const rejected = await likesFn.main({ action: 'vote', votes: tooMany });
  assert(!rejected.ok, 'cloud function rejects batches over 50');

  const src = fs.readFileSync(path.join(root, 'cloudfunctions/likes/index.js'), 'utf8');
  assert(/getWXContext\(\)/.test(src), 'cloud function reads WX context');
  assert(/runTransaction/.test(src), 'cloud function uses transaction');
  assert(!/event\.voter/.test(src), 'cloud function does not trust event.voter');
}

/* ---------------- runtime compatibility ---------------- */

function testMiniProgramSources() {
  const files = [
    'utils/store.js', 'utils/likes.js', 'utils/search.js', 'utils/motion.js', 'utils/stats.js',
    'utils/prefs.js', 'utils/filters.js', 'utils/share.js',
    'utils/feedback.js', 'utils/menuSync.js', 'utils/menuSchema.js',
    'pages/search/search.js', 'pages/shop/shop.js', 'pages/halls/halls.js',
    'pages/cart/cart.js', 'pages/profile/profile.js', 'app.js'
  ];
  files.concat([
    'utils/tween.js', 'utils/windowing.js', 'utils/highlight.js', 'utils/recent.js', 'utils/layout.js',
    'components/dish-row/index.js', 'components/shop-card/index.js', 'components/bottom-sheet/index.js',
    'custom-tab-bar/index.js'
  ]).forEach((f) => {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    assert(!/\brequire\(['"]fs['"]\)/.test(src), f + ' has no Node fs');
    assert(!/\bprocess\./.test(src), f + ' has no process API');
  });
  const searchSrc = fs.readFileSync(path.join(root, 'pages/search/search.js'), 'utf8');
  assert(!/results\.length >= 500/.test(searchSrc), 'search page no longer truncates at 500');
  assert(/SEARCH_DELAY/.test(searchSrc) && /setTimeout/.test(searchSrc), 'search input is debounced');
  assert(/results\[' \+ \(start \+ i\) \+ '\]/.test(searchSrc) || /results\[' \+ \(start \+ i\)/.test(searchSrc) || /results\[' \+ \(start/.test(searchSrc), 'search load-more uses incremental path updates');
  const searchWxml = fs.readFileSync(path.join(root, 'pages/search/search.wxml'), 'utf8');
  assert(/goBack/.test(searchWxml), 'search page has back button');
  const appJson = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  assertEqual(appJson.lazyCodeLoading, 'requiredComponents', 'app.json enables lazyCodeLoading');
  assertEqual(appJson.resizable, true, 'app.json enables resizable for foldables and tablets');
  assert(!appJson.renderer && !/"renderer"\s*:\s*"skyline"/.test(fs.readFileSync(path.join(root, 'app.json'), 'utf8')), 'Skyline renderer stays disabled');
  ['components/shop-card/index.wxml', 'components/dish-row/index.wxml', 'pages/shop/shop.wxml'].forEach((f) => {
    const wxml = fs.readFileSync(path.join(root, f), 'utf8');
    assert(/lazy-load/.test(wxml), f + ' lazy-loads list images');
    const fors = wxml.match(/wx:for="/g) || [];
    const keys = wxml.match(/wx:key="/g) || [];
    assert(keys.length >= fors.length, f + ' keeps wx:key on wx:for lists');
  });
  ['pages/halls/halls.wxml', 'pages/shops/shops.wxml', 'pages/search/search.wxml'].forEach((f) => {
    const wxml = fs.readFileSync(path.join(root, f), 'utf8');
    const fors = wxml.match(/wx:for="/g) || [];
    const keys = wxml.match(/wx:key="/g) || [];
    assert(keys.length >= fors.length, f + ' keeps wx:key on wx:for lists');
  });
  const storeSrc = fs.readFileSync(path.join(root, 'utils/store.js'), 'utf8');
  assert(/format: STORAGE_FORMAT/.test(storeSrc) || /STORAGE_FORMAT/.test(storeSrc), 'store writes compact storage format');
  assert(/customShops/.test(storeSrc) && /customDishes/.test(storeSrc), 'store persists custom menu deltas');
  const appWxss = fs.readFileSync(path.join(root, 'app.wxss'), 'utf8');
  assert(/prefers-reduced-motion:\s*reduce/.test(appWxss), 'app.wxss respects reduced motion');
  assert(/@keyframes modalIn/.test(appWxss) && /transform:/.test(appWxss), 'modal enter uses transform/opacity');
  assert(!/transition:[^;]*(max-height|padding|margin|width|height|top|left)/.test(appWxss), 'app.wxss does not animate layout properties');
  ['pages/halls/halls.wxss', 'pages/shop/shop.wxss'].forEach((f) => {
    const wxss = fs.readFileSync(path.join(root, f), 'utf8');
    assert(!/transition:[^;]*(max-height|padding|margin-top)/.test(wxss), f + ' no longer animates collapse layout');
  });
  const hallsWxml = fs.readFileSync(path.join(root, 'pages/halls/halls.wxml'), 'utf8');
  const shopWxml = fs.readFileSync(path.join(root, 'pages/shop/shop.wxml'), 'utf8');
  const tabWxml = fs.readFileSync(path.join(root, 'custom-tab-bar/index.wxml'), 'utf8');
  const shopCardWxml = fs.readFileSync(path.join(root, 'components/shop-card/index.wxml'), 'utf8');
  const dishRowWxml = fs.readFileSync(path.join(root, 'components/dish-row/index.wxml'), 'utf8');
  assert(/hover-class="press-hover"/.test(hallsWxml) || /hover-class="press-hover"/.test(shopCardWxml), 'halls cards use unified press hover');
  assert(/hover-class="press-hover"/.test(shopWxml) || /hover-class="press-hover"/.test(dishRowWxml), 'shop actions use unified press hover');
  assert(/hover-class="press-hover"/.test(tabWxml), 'tab bar uses unified press hover');
  const motionSrc = fs.readFileSync(path.join(root, 'utils/motion.js'), 'utf8');
  assert(/wx\.vibrateShort\(\{\s*type:\s*'light'\s*\}\)/.test(motionSrc), 'haptic helper uses light vibrateShort');
  const shopJs = fs.readFileSync(path.join(root, 'pages/shop/shop.js'), 'utf8');
  const cartJs = fs.readFileSync(path.join(root, 'pages/cart/cart.js'), 'utf8');
  const hallsJs = fs.readFileSync(path.join(root, 'pages/halls/halls.js'), 'utf8');
  assert(/hapticLight/.test(shopJs) && /hapticLight/.test(cartJs) && (/hapticLight/.test(hallsJs) || /hapticMedium/.test(hallsJs)), 'key actions trigger light haptic');
  assert(/searching/.test(searchSrc) && /loadingMore/.test(searchSrc), 'search exposes loading and load-more states');
  const statsWxml = fs.readFileSync(path.join(root, 'pages/stats/stats.wxml'), 'utf8');
  assert(/本周/.test(statsWxml) && /本月/.test(statsWxml) && /全部/.test(statsWxml), 'stats page has week/month/all switcher');
  assert(/花费趋势/.test(statsWxml) && /食堂分布/.test(statsWxml), 'stats page has trend and hall distribution');
  assert(/常吃菜品/.test(statsWxml) && /常去店铺/.test(statsWxml), 'stats page has dish and shop rankings');
  const statsWxss = fs.readFileSync(path.join(root, 'pages/stats/stats.wxss'), 'utf8');
  assert(/tabular-nums/.test(statsWxss), 'stats numbers use tabular figures');
  assert(/预算/.test(statsWxml), 'stats page has meal budget');
  const shopWxml2 = fs.readFileSync(path.join(root, 'pages/shop/shop.wxml'), 'utf8');
  assert(/常吃收藏/.test(shopWxml2) && /踩雷避坑/.test(shopWxml2), 'shop page can favorite or blacklist');
  assert(/open-type="share"/.test(shopWxml2), 'shop page has native share button');
  const hallsWxml2 = fs.readFileSync(path.join(root, 'pages/halls/halls.wxml'), 'utf8');
  assert(/放宽条件/.test(hallsWxml2) && /排除近3天吃过/.test(hallsWxml2), 'randomizer exposes filters and relax action');
  const searchWxml2 = fs.readFileSync(path.join(root, 'pages/search/search.wxml'), 'utf8');
  assert(/10元以下/.test(searchWxml2) && /性价比高/.test(searchWxml2), 'search page has price and tag filters');
  const shopWxml3 = fs.readFileSync(path.join(root, 'pages/shop/shop.wxml'), 'utf8');
  assert(/纠错上报/.test(shopWxml3), 'shop page has feedback entry');
  const profileWxml = fs.readFileSync(path.join(root, 'pages/profile/profile.wxml'), 'utf8');
  assert(/检查更新/.test(profileWxml) && /菜单版本/.test(profileWxml), 'profile shows menu version and update check');
  const feedbackFn = fs.readFileSync(path.join(root, 'cloudfunctions/feedback/index.js'), 'utf8');
  assert(/getWXContext\(\)/.test(feedbackFn), 'feedback cloud function reads OPENID');
  assert(!/event\.openid/.test(feedbackFn) && !/event\.voter/.test(feedbackFn), 'feedback cloud function ignores client identity');
  assert(/runTransaction/.test(feedbackFn), 'feedback cloud function rate-limits inside a transaction');

  const pages = [
    ['pages/halls/halls.wxml', 'pages/halls/halls.js'],
    ['pages/shop/shop.wxml', 'pages/shop/shop.js'],
    ['pages/search/search.wxml', 'pages/search/search.js'],
    ['pages/cart/cart.wxml', 'pages/cart/cart.js'],
    ['pages/stats/stats.wxml', 'pages/stats/stats.js'],
    ['pages/profile/profile.wxml', 'pages/profile/profile.js'],
    ['pages/shops/shops.wxml', 'pages/shops/shops.js'],
    ['custom-tab-bar/index.wxml', 'custom-tab-bar/index.js'],
    ['components/dish-row/index.wxml', 'components/dish-row/index.js'],
    ['components/shop-card/index.wxml', 'components/shop-card/index.js'],
    ['components/bottom-sheet/index.wxml', 'components/bottom-sheet/index.js']
  ];
  pages.forEach(([wxmlPath, jsPath]) => {
    const wxml = fs.readFileSync(path.join(root, wxmlPath), 'utf8');
    const js = fs.readFileSync(path.join(root, jsPath), 'utf8');
    const fors = wxml.match(/wx:for="/g) || [];
    const keys = wxml.match(/wx:key="/g) || [];
    assert(keys.length >= fors.length, wxmlPath + ' keeps wx:key on every wx:for');
    const handlerRe = /\b(?:bind|catch)(?::)?[a-zA-Z]+="([A-Za-z_][A-Za-z0-9_]*)"/g;
    let match;
    while ((match = handlerRe.exec(wxml))) {
      const name = match[1];
      const declared = new RegExp('(?:^|\\n)\\s*(?:async\\s+)?' + name + '\\s*\\(|' + name + '\\s*:\\s*(?:async\\s+)?function|' + name + '\\s*:\\s*\\(');
      assert(declared.test(js), wxmlPath + ' handler ' + name + ' exists in ' + jsPath);
    }
  });

  const wxssFiles = [
    'app.wxss', 'pages/halls/halls.wxss', 'pages/shop/shop.wxss', 'pages/search/search.wxss',
    'pages/cart/cart.wxss', 'pages/stats/stats.wxss', 'pages/profile/profile.wxss',
    'pages/shops/shops.wxss', 'custom-tab-bar/index.wxss',
    'components/dish-row/index.wxss', 'components/shop-card/index.wxss',
    'components/bottom-sheet/index.wxss'
  ];
  wxssFiles.forEach((f) => {
    const css = fs.readFileSync(path.join(root, f), 'utf8');
    const blocks = css.match(/@keyframes[^{]+\{[\s\S]*?\n\}/g) || [];
    blocks.forEach((block) => {
      const props = block.match(/[a-zA-Z-]+\s*:/g) || [];
      props.forEach((prop) => {
        const name = prop.replace(':', '').trim();
        assert(name === 'transform' || name === 'opacity', f + ' keyframes only animate transform/opacity, found ' + name);
      });
    });
  });
  const shopWxmlMissing = fs.readFileSync(path.join(root, 'pages/shop/shop.wxml'), 'utf8');
  assert(/shopMissing/.test(shopWxmlMissing), 'shop page handles missing share-link shops');
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  assert(/每人每天一票/.test(readme), 'README describes daily voting');
  assert(!/一人一票/.test(readme), 'README no longer says one vote forever');
  assert(/layout\.js/.test(readme), 'README mentions layout helper');
}

function parseJsonFile(rel) {
  const raw = fs.readFileSync(path.join(root, rel), 'utf8');
  return JSON.parse(raw);
}

function testPhaseComponents() {
  ['dish-row', 'shop-card', 'bottom-sheet'].forEach((name) => {
    const base = 'components/' + name + '/index';
    ['js', 'json', 'wxml', 'wxss'].forEach((ext) => {
      assert(fs.existsSync(path.join(root, base + '.' + ext)), name + ' has ' + ext);
    });
    const json = parseJsonFile(base + '.json');
    assert(json.component === true, name + ' json marks component');
    const js = fs.readFileSync(path.join(root, base + '.js'), 'utf8');
    if (name === 'dish-row') {
      assert(/pureDataPattern:\s*\/\^_\//.test(js), 'dish-row uses pureDataPattern /^_/');
    }
    const wxml = fs.readFileSync(path.join(root, base + '.wxml'), 'utf8');
    const handlerRe = /\b(?:bind|catch)(?::)?[a-zA-Z]+="([A-Za-z_][A-Za-z0-9_]*)"/g;
    let match;
    while ((match = handlerRe.exec(wxml))) {
      const declared = new RegExp(match[1] + '\\s*\\(|' + match[1] + '\\s*:');
      assert(declared.test(js), name + ' handler ' + match[1] + ' exists');
    }
  });

  const sheetWxml = fs.readFileSync(path.join(root, 'components/bottom-sheet/index.wxml'), 'utf8');
  const sheetWxs = fs.readFileSync(path.join(root, 'components/bottom-sheet/sheet.wxs'), 'utf8');
  assert(/<wxs\s+module="sheet"\s+src="\.\/sheet\.wxs"/.test(sheetWxml), 'bottom-sheet references sheet.wxs');
  assert(/sheet\.touchstart/.test(sheetWxml) && /sheet\.touchmove/.test(sheetWxml) && /sheet\.touchend/.test(sheetWxml), 'bottom-sheet binds WXS touch handlers');
  assert(/function touchstart/.test(sheetWxs) && /function touchmove/.test(sheetWxs) && /function touchend/.test(sheetWxs), 'sheet.wxs exports touch handlers');
  assert(/module\.exports/.test(sheetWxs), 'sheet.wxs has module.exports');
  assert(/64rpx/.test(fs.readFileSync(path.join(root, 'components/bottom-sheet/index.wxss'), 'utf8')), 'bottom-sheet grabber is 64rpx wide');
  assert(/env\(safe-area-inset-bottom\)/.test(fs.readFileSync(path.join(root, 'components/bottom-sheet/index.wxss'), 'utf8')), 'bottom-sheet pads safe area');

  const swipeWxs = fs.readFileSync(path.join(root, 'pages/cart/swipe.wxs'), 'utf8');
  const cartWxml = fs.readFileSync(path.join(root, 'pages/cart/cart.wxml'), 'utf8');
  assert(/<wxs\s+module="swipe"\s+src="\.\/swipe\.wxs"/.test(cartWxml), 'cart references swipe.wxs');
  assert(/swipe\.touchstart/.test(cartWxml) && /swipe\.touchend/.test(cartWxml), 'cart binds WXS swipe handlers');
  assert(/function touchstart/.test(swipeWxs) && /axis/.test(swipeWxs), 'swipe.wxs locks axis');
  assert(/打卡已吃/.test(cartWxml) && /删除/.test(cartWxml), 'cart swipe reveals eat and delete actions');

  const shopWxml = fs.readFileSync(path.join(root, 'pages/shop/shop.wxml'), 'utf8');
  const shopWxss = fs.readFileSync(path.join(root, 'pages/shop/shop.wxss'), 'utf8');
  assert(/position:\s*sticky/.test(shopWxss), 'shop category bar is sticky');
  assert(/dish-row/.test(shopWxml), 'shop page uses dish-row component');
  assert(/bottom-sheet/.test(shopWxml), 'shop page uses bottom-sheet');

  const appJson = parseJsonFile('app.json');
  assert(!appJson.renderer && !/"renderer"\s*:\s*"skyline"/.test(fs.readFileSync(path.join(root, 'app.json'), 'utf8')), 'Skyline renderer stays disabled');
  const appWxss = fs.readFileSync(path.join(root, 'app.wxss'), 'utf8');
  assert(/--bg-page/.test(appWxss) && /--accent/.test(appWxss) && /--glass-bg/.test(appWxss), 'app.wxss defines design tokens');
  assert(/backdrop-filter:\s*blur\(18px\)/.test(appWxss) || /backdrop-filter:\s*blur\(18px\)/.test(fs.readFileSync(path.join(root, 'custom-tab-bar/index.wxss'), 'utf8') + fs.readFileSync(path.join(root, 'components/bottom-sheet/index.wxss'), 'utf8')), 'floating chrome has liquid glass blur');
  const dishWxss = fs.readFileSync(path.join(root, 'components/dish-row/index.wxss'), 'utf8');
  const cardWxss = fs.readFileSync(path.join(root, 'components/shop-card/index.wxss'), 'utf8');
  assert(!/backdrop-filter/.test(dishWxss) && !/backdrop-filter/.test(cardWxss), 'list cards do not use backdrop-filter');
  const tabWxss = fs.readFileSync(path.join(root, 'custom-tab-bar/index.wxss'), 'utf8');
  const shopWxssGlass = fs.readFileSync(path.join(root, 'pages/shop/shop.wxss'), 'utf8');
  const searchWxssGlass = fs.readFileSync(path.join(root, 'pages/search/search.wxss'), 'utf8');
  assert(/--glass-bg-blur:\s*rgba\(255,\s*255,\s*255,\s*0\.76\)/.test(appWxss), 'app.wxss keeps 76% liquid glass fill');
  assert(/@supports \(\(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\)\)/.test(appWxss), 'app.wxss gates glass behind backdrop-filter support');
  assert(/background:\s*var\(--glass-bg-blur/.test(appWxss), 'supported glass uses the translucent token');
  assert(/\.no-glass/.test(appWxss), 'app.wxss exposes no-glass downgrade');
  [tabWxss, shopWxssGlass, searchWxssGlass].forEach((css, i) => {
    const name = ['tab-bar', 'shop category', 'search bar'][i];
    assert(/@supports/.test(css) && /0\.76/.test(css), name + ' restores translucent glass when blur is supported');
    assert(!/background:\s*rgba\(255,\s*255,\s*255,\s*0\.96\)/.test(css), name + ' no longer hard-overrides glass with 96% white');
  });
  const sheetWxss = fs.readFileSync(path.join(root, 'components/bottom-sheet/index.wxss'), 'utf8');
  assert(!/120rpx/.test(sheetWxss), 'bottom-sheet no longer reserves a dead tab-bar gap');
  assert(/max-width:\s*520px/.test(sheetWxss), 'bottom-sheet centers as a 520px card on wide screens');
  assert(/width:\s*520px/.test(tabWxss) && /max-width:\s*520px/.test(tabWxss), 'tab bar becomes a centered 520px pill on wide screens');
  const hallsWxss = fs.readFileSync(path.join(root, 'pages/halls/halls.wxss'), 'utf8');
  assert(/@media \(min-width:\s*600px\)/.test(hallsWxss) && /repeat\(2, minmax\(0, 1fr\)\)/.test(hallsWxss), 'halls uses a 2-column shop grid on foldables');
  assert(/@media \(min-width:\s*900px\)/.test(hallsWxss) && /repeat\(3, minmax\(0, 1fr\)\)/.test(hallsWxss), 'halls uses a 3-column shop grid on tablets');
  assert(/max-width:\s*1120px/.test(hallsWxss), 'halls workspace is capped at 1120px');
  assert(/@media \(min-width:\s*720px\)/.test(shopWxssGlass) && /shop-split/.test(shopWxssGlass), 'shop page switches to master-detail on wide screens');
  const statsWxssWide = fs.readFileSync(path.join(root, 'pages/stats/stats.wxss'), 'utf8');
  assert(/@media \(min-width:\s*680px\)/.test(statsWxssWide) && /stats-bento/.test(statsWxssWide), 'stats page uses a bento dashboard on wide screens');
  const cartWxssWide = fs.readFileSync(path.join(root, 'pages/cart/cart.wxss'), 'utf8');
  assert(/@media \(min-width:\s*720px\)/.test(cartWxssWide) && /cart-split/.test(cartWxssWide), 'cart page uses a split summary layout on wide screens');
  assert(/@media \(min-width:\s*640px\)/.test(searchWxssGlass) && /@media \(min-width:\s*960px\)/.test(searchWxssGlass), 'search results use 2/3 column grids on wide screens');
  assert(/@media \(max-width:\s*360px\)/.test(appWxss), 'app.wxss polishes compact phones');
  assert(/@media \(min-width:\s*600px\)/.test(appWxss) && /font-size:\s*15px/.test(appWxss), 'wide viewports pin type to px instead of overscaled rpx');
  const swipeWxsEdge = fs.readFileSync(path.join(root, 'pages/cart/swipe.wxs'), 'utf8');
  assert(/startX <= 24/.test(swipeWxsEdge) && /ww - 24/.test(swipeWxsEdge), 'cart swipe ignores 24px screen-edge starts');
  const dishRowWxmlErr = fs.readFileSync(path.join(root, 'components/dish-row/index.wxml'), 'utf8');
  assert(/binderror="onImageError"/.test(dishRowWxmlErr), 'dish images fall back after load errors');
  const likesSrc = fs.readFileSync(path.join(root, 'utils/likes.js'), 'utf8');
  const feedbackSrc = fs.readFileSync(path.join(root, 'utils/feedback.js'), 'utf8');
  const menuSyncSrc = fs.readFileSync(path.join(root, 'utils/menuSync.js'), 'utf8');
  assert(/withTimeout/.test(likesSrc) && /withTimeout/.test(feedbackSrc) && /withTimeout/.test(menuSyncSrc), 'cloud helpers use short client timeouts');
}

function testTweenHelper() {
  const tween = require('../utils/tween');
  const seen = [];
  tween.tweenNumber(0, 10, 0, (v) => seen.push(v), { reducedMotion: false });
  assertEqual(seen[seen.length - 1], 10, '0-duration tween jumps to final value');

  const neg = [];
  tween.tweenNumber(-4, 0, 0, (v) => neg.push(v));
  assertEqual(neg[0], 0, 'negative to zero lands on zero');

  const skipped = [];
  tween.tweenNumber(3, 9, 200, (v) => skipped.push(v), { reducedMotion: true });
  assertEqual(skipped.length, 1, 'reduced-motion skip emits a single update');
  assertEqual(skipped[0], 9, 'reduced-motion skip lands on final value');

  let finalVal = null;
  const cancel = tween.tweenNumber(1.5, 8.25, 200, (v, p) => {
    if (p >= 1) finalVal = v;
  }, {
    reducedMotion: false,
    now: (() => { let t = 0; return () => { t += 200; return t; }; })(),
    schedule: (fn) => { fn(); return 1; },
    cancel: () => {}
  });
  cancel();
  assertEqual(finalVal, 8.25, 'tween final value is exact');
}

function testLazySearchAndWindow(seed) {
  resetStorage();
  const store = reload('../utils/store');
  store.resetCache();
  store.init();
  store.load();
  assert(!store.searchIndexReady(), 'cold start does not build lowercase search rows');
  const light = store.getIndex();
  assert(light.shopById && light.dishById && !light.searchRows, 'startup index stays lightweight');
  const warmed = store.ensureSearchIndex();
  assert(warmed.searchRows && warmed.searchRows.length === store.load().dishes.length, 'ensureSearchIndex builds one row per dish');
  assert(store.searchIndexReady(), 'search index marked ready after first build');

  const { searchDishes } = require('../utils/search');
  const formatYuan = (cents) => '¥' + (cents / 100).toFixed(2);
  const eager = searchDishes(seed, '肉', formatYuan);
  store.resetCache();
  store.load();
  const lazy = searchDishes(store.load(), '肉', formatYuan);
  assertEqual(lazy.results.length, eager.results.length, 'lazy search index keeps the same 肉 match count');
  assertEqual(lazy.searchHalls.length, eager.searchHalls.length, 'lazy search index keeps hall grouping');

  const windowing = require('../utils/windowing');
  assert(!windowing.shouldWindow(120), '120 items stay fully rendered');
  assert(windowing.shouldWindow(121), 'lists above 120 enable windowing');
  const items = [];
  for (let i = 0; i < 130; i++) items.push({ key: 'k' + i });
  const chunks = windowing.chunkList(items, 40);
  assertEqual(chunks.length, 4, '130 items split into 4 chunks of 40');
  assert(chunks[0].visible && chunks[2].visible && !chunks[3].visible, 'initial window keeps the first chunks visible');
  const moved = windowing.applyVisibility(chunks, [3]);
  assert(windowing.applyVisibility(moved, [])[3].visible, 'no visibility report keeps the current chunks open');
  assert(moved[3].visible && moved[2].visible && !moved[0].visible, 'windowing keeps neighbors and collapses far chunks');
  assertEqual(windowing.flattenVisible(moved).length, moved.filter((c) => c.visible).reduce((s, c) => s + c.count, 0), 'visible flatten matches visible chunks');
}

/** 拆成 { media, selector, decls } 列表；@supports 视同基础规则，@keyframes 跳过。 */
function parseWxss(css) {
  const rules = [];
  const src = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const walk = (text, media) => {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf('{', i);
      if (open < 0) return;
      let depth = 1;
      let end = open + 1;
      while (end < text.length && depth) {
        if (text[end] === '{') depth++;
        if (text[end] === '}') depth--;
        end++;
      }
      const head = text.slice(i, open).trim();
      const body = text.slice(open + 1, end - 1);
      if (/^@media/.test(head)) walk(body, head);
      else if (/^@supports/.test(head)) walk(body, media);
      else if (head[0] !== '@') {
        head.split(',').forEach((selector) => {
          rules.push({ media, selector: selector.trim(), decls: body.split(';').map((d) => d.split(':').map((x) => x.trim())).filter((d) => d.length === 2) });
        });
      }
      i = end;
    }
  };
  walk(src, '');
  return rules;
}

function wxssFiles() {
  const out = ['app.wxss', 'custom-tab-bar/index.wxss'];
  ['pages', 'components'].forEach((dir) => {
    fs.readdirSync(path.join(root, dir)).forEach((name) => {
      fs.readdirSync(path.join(root, dir, name)).filter((f) => /\.wxss$/.test(f)).forEach((f) => out.push(dir + '/' + name + '/' + f));
    });
  });
  return out;
}

/** 1024px 平板上 1rpx≈1.37px：基础规则里偏大的 rpx 必须在宽屏断点里有同类名、同属性的 px 覆盖。 */
function testWideScreenStyles() {
  const LARGE = { 'font-size': 20, width: 60, height: 60, 'min-height': 60, padding: 20, margin: 20, gap: 16 };
  const familyOf = (prop) => prop.replace(/^(padding|margin)-.*/, '$1');
  const classOf = (selector) => {
    const last = selector.split(/[\s>+~]+/).pop();
    const m = last.match(/\.[\w-]+/);
    return m && !/::/.test(last) ? m[0] : '';
  };
  const markup = wxssFiles().map((f) => path.join(root, f.replace(/\.wxss$/, '.wxml'))).filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  /* 食堂侧栏在 >=600px 整体隐藏，不需要 px 覆盖 */
  const HIDDEN_WIDE = ['.side', '.side-tail', '.side-item', '.side-name'];
  const isUsed = (cls) => HIDDEN_WIDE.indexOf(cls) < 0 && markup.indexOf(cls.slice(1)) >= 0;
  const files = wxssFiles().map((file) => ({ file, rules: parseWxss(fs.readFileSync(path.join(root, file), 'utf8')) }));
  const wideOf = (rules) => {
    const map = {};
    rules.filter((r) => /min-width:\s*(600|640|680)px/.test(r.media)).forEach((r) => {
      r.decls.forEach(([prop, value]) => {
        if (!/rpx/.test(value)) map[classOf(r.selector) + '|' + familyOf(prop)] = true;
      });
    });
    return map;
  };
  const shared = wideOf([].concat(...files.filter((f) => !/^pages\//.test(f.file)).map((f) => f.rules)));
  const missing = [];
  files.forEach(({ file, rules }) => {
    const own = wideOf(rules);
    rules.filter((r) => !r.media).forEach((r) => {
      r.decls.forEach(([prop, value]) => {
        const family = familyOf(prop);
        const limit = LARGE[family];
        const max = Math.max(0, ...(value.match(/[\d.]+(?=rpx)/g) || []).map(Number));
        const cls = classOf(r.selector);
        if (!limit || max < limit || !cls || !isUsed(cls)) return;
        if (!own[cls + '|' + family] && !shared[cls + '|' + family]) missing.push(file + ' ' + r.selector + ' { ' + prop + ': ' + value + ' }');
      });
    });
    rules.forEach((r) => r.decls.filter((d) => d[0] === 'grid-template-columns').forEach((d) => {
      assert(!/1fr/.test(d[1].replace(/minmax\(0, 1fr\)/g, '')), file + ' ' + r.selector + ' grid tracks use minmax(0, 1fr)');
    }));
  });
  assert(parseWxss(fs.readFileSync(path.join(root, 'pages/halls/halls.wxss'), 'utf8')).some((r) => /min-width:\s*600px/.test(r.media) && r.selector === '.side' && r.decls.some((d) => d[0] === 'display' && d[1] === 'none')), 'halls sidebar is hidden on wide screens');
  assert(!missing.length, 'large rpx values have px overrides on wide screens:\n  ' + missing.join('\n  '));

  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const tabRules = parseWxss(read('custom-tab-bar/index.wxss')).filter((r) => /min-width/.test(r.media));
  assert(tabRules.some((r) => r.decls.some((d) => d[0] === 'overflow' && d[1] === 'visible')), 'wide tab bar pill does not clip the cart badge');
  const shopWxml = read('pages/shop/shop.wxml');
  assert(/scroll-x="\{\{!shopSplit\}\}"/.test(shopWxml) && /scroll-y="\{\{shopSplit\}\}"/.test(shopWxml), 'shop categories scroll vertically in the split layout');
  assert(/shopSplit \? '' : [^}]*navPadRight/.test(shopWxml), 'shop sidebar title ignores the capsule inset in the split layout');
}

function testLayoutHelpers() {
  const windowing = require('../utils/windowing');
  assertEqual(windowing.placeholderHeight(42, 390), 42 * windowing.ROW_RPX + 'rpx', 'phone placeholder is one column in rpx');
  assertEqual(windowing.placeholderHeight(42, 768), 21 * 82 + 'px', 'two-column placeholder counts rows');
  assertEqual(windowing.placeholderHeight(41, 1024), 14 * 82 + 'px', 'three-column placeholder rounds rows up');

  const layout = require('../utils/layout');
  assertEqual(layout.breakpointOf(320), 'compact', '<=360px is compact');
  assertEqual(layout.breakpointOf(360), 'compact', '360px stays compact');
  assertEqual(layout.breakpointOf(361), 'phone', '361px is phone');
  assertEqual(layout.breakpointOf(599), 'phone', '599px is phone');
  assertEqual(layout.breakpointOf(600), 'foldable', '600px is foldable');
  assertEqual(layout.breakpointOf(899), 'foldable', '899px is foldable');
  assertEqual(layout.breakpointOf(900), 'tablet', '900px is tablet');

  const metrics = layout.getNavMetrics();
  assert(metrics.statusBarHeight >= 20, 'capsule metrics fall back to a safe status bar');
  assert(metrics.navBarHeight >= 32, 'capsule metrics fall back to a safe nav height');
  assert(metrics.capsuleRightPad >= 12, 'capsule metrics reserve right-side clearance');
  assert(metrics.menuButton && metrics.menuButton.width, 'menu button fallback has a width');

  assert(!layout.shouldDowngradeGlass({ benchmarkLevel: -1 }), 'unknown benchmark keeps glass');
  assert(!layout.shouldDowngradeGlass({ benchmarkLevel: 0 }), 'zero benchmark keeps glass');
  assert(layout.shouldDowngradeGlass({ benchmarkLevel: 10 }), 'low benchmark downgrades glass');
  assert(!layout.shouldDowngradeGlass({ benchmarkLevel: 20 }), 'benchmark 20 keeps glass');
  assert(!layout.shouldDowngradeGlass({ benchmarkLevel: 35 }), 'high benchmark keeps glass');

  const monthBars = [];
  for (let day = 1; day <= 31; day++) {
    const spend = day === 12 ? 4800 : 800 + day * 10;
    monthBars.push({
      key: '2026-12-' + (day < 10 ? '0' + day : '' + day),
      label: String(day),
      spendCents: spend,
      valueText: '¥' + (spend / 100).toFixed(2),
      peak: day === 12
    });
  }
  const thinned = layout.thinTrendLabels(monthBars, { todayKey: '2026-12-29' });
  const shown = thinned.filter((b) => b.showValue);
  assert(shown.length < 31, 'dense month trend thins value labels');
  assert(shown.length <= 12, 'dense month trend keeps a sparse label set');
  assert(thinned[11].showValue, 'peak bar keeps its value label');
  assert(thinned[28].showValue, 'today bar keeps its value label');
  const tapped = layout.thinTrendLabels(monthBars, { todayKey: '2026-12-29', activeKey: '2026-12-08' });
  assert(tapped[7].active && tapped[7].showValue, 'tapped bar stays labeled');
  const labelGap = (bars) => {
    const at = bars.map((b, i) => (b.showValue ? i : -1)).filter((i) => i >= 0);
    return Math.min(...at.slice(1).map((n, i) => n - at[i]));
  };
  for (let peak = 0; peak < 31; peak++) {
    const bars = monthBars.map((b, i) => Object.assign({}, b, { peak: i === peak }));
    for (let tap = -1; tap < 31; tap++) {
      const res = layout.thinTrendLabels(bars, { todayKey: '2026-12-29', activeKey: tap < 0 ? '' : bars[tap].key });
      if (labelGap(res) < layout.TREND_LABEL_GAP || (tap >= 0 && !res[tap].showValue) || (tap < 0 && !res[peak].showValue)) {
        assert(false, 'trend labels collide or drop priority: peak ' + peak + ', tapped ' + tap);
      }
    }
  }
  assert(labelGap(thinned) >= layout.TREND_LABEL_GAP, 'trend value labels keep a safe distance');
  const weekBars = [];
  for (let i = 0; i < 7; i++) {
    weekBars.push({ key: 'w' + i, valueText: '¥1.00', spendCents: 100, peak: i === 3 });
  }
  assert(layout.thinTrendLabels(weekBars).every((b) => b.showValue), 'week trend keeps every value label');

}

function testHighlightAndRecent() {
  const highlight = require('../utils/highlight');
  const recent = require('../utils/recent');
  const segs = highlight.splitHighlight('招牌猪脚饭', '猪脚');
  assertEqual(segs.length, 3, 'highlight splits prefix match suffix');
  assertEqual(segs[1].text, '猪脚', 'highlight middle segment is the keyword');
  assert(segs[1].hit, 'keyword segment is marked hit');
  const none = highlight.splitHighlight('肠粉', '牛肉');
  assertEqual(none.length, 1, 'no match stays a single segment');
  assert(!none[0].hit, 'no match is not highlighted');
  const ci = highlight.splitHighlight('Beef饭', 'beef');
  assert(ci.some((s) => s.hit && s.text === 'Beef'), 'highlight is case-insensitive');

  let list = recent.pushRecent([], '烧腊');
  list = recent.pushRecent(list, '肠粉');
  list = recent.pushRecent(list, '烧腊');
  assertEqual(list[0], '烧腊', 'recent search moves repeated keyword to front');
  assertEqual(list.length, 2, 'recent search deduplicates');
  for (let i = 0; i < 10; i++) list = recent.pushRecent(list, '词' + i);
  assertEqual(list.length, 8, 'recent search keeps at most 8 items');
  assertEqual(recent.clearRecent().length, 0, 'clear recent returns empty list');
  assert(recent.CAMPUS_PILLS.indexOf('麻辣烫') >= 0, 'campus pills include 麻辣烫');
}

/** 在内存里运行真实页面代码：setData 直接写 data，不渲染。 */
function mountPage(file, query) {
  let def;
  global.Page = (d) => { def = d; };
  reload('../' + file);
  const page = Object.assign({}, def, {
    data: JSON.parse(JSON.stringify(def.data)),
    setData(patch, cb) {
      Object.keys(patch).forEach((key) => {
        const parts = key.replace(/\[(\d+)\]/g, '.$1').split('.');
        let cur = this.data;
        parts.slice(0, -1).forEach((p) => { cur = cur[p]; });
        cur[parts[parts.length - 1]] = patch[key];
      });
      if (cb) cb.call(this);
    },
    selectComponent() { return null; }
  });
  if (page.onLoad) page.onLoad(query || {});
  return page;
}

const tapOn = (dataset) => ({ currentTarget: { dataset }, detail: {} });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function testStoreRegressions(seed) {
  const store = require('../utils/store');
  const fresh = () => { resetStorage(); store.resetCache(); store.init(); store.load(); };
  const plain = seed.dishes.find((d) => d.price && !d.sizes);

  fresh();
  store.changeCartQuantity(plain.id, '', 1);
  store.toggleCartDone(plain.id, '', '');
  store.addToCart(plain.id, '', 1);
  assertEqual(store.loadEatLogs()[0].priceCents, plain.price, 'adding an eaten dish again keeps the old record amount');
  assert(store.load().cart.length === 1 && !store.load().cart[0].done && store.load().cart[0].quantity === 1, 'adding an eaten dish again creates a fresh uneaten line');
  store.addToCart(plain.id, '', 2);
  assertEqual(store.cartCountOfDish(plain.id), 3, 'adding an uneaten dish accumulates');
  store.toggleCartDone(plain.id, '', '');
  assertEqual(store.loadEatLogs().length, 2, 'the second meal gets its own record');
  store.rateEatLog(store.load().cart[0].eatLogId, 5);
  store.changeCartQuantity(plain.id, '', 1);
  assertEqual(store.loadEatLogs().map((l) => l.priceCents).join(), [plain.price, plain.price * 4].join(), 'quantity change only touches the record of its own line');

  fresh();
  const maxDish = Math.max(...seed.dishes.map((d) => d.id));
  const upgrade = (version, extra) => store.applyRemoteMenu({ version, halls: seed.halls, shops: seed.shops, dishes: seed.dishes.concat(extra) });
  const mine = store.addDish(1, '自加菜', '推荐', '', 1200);
  assert(mine >= store.CUSTOM_ID_BASE, 'new custom dishes use the reserved id range');
  assertEqual(store.exportSeed().dishes.find((d) => d.name === '自加菜').id, maxDish + 1, 'exportSeed renumbers custom dishes after the official ids');

  /* 旧版本留下的自加菜编号紧跟官方 id，升级时会被官方新菜占用 */
  const legacyId = maxDish + 1;
  fresh();
  storage.hc_data = Object.assign({}, storage.hc_data, {
    customDishes: [{ id: legacyId, shopId: 1, name: '自加菜', category: '推荐', price: 1200, custom: true }],
    cart: [{ dishId: legacyId, shopId: 1, dishName: '自加菜', price: 1200, quantity: 2, note: '', size: '' }],
    prefs: { favDishes: [legacyId], notes: { shops: {}, dishes: { [legacyId]: '少盐' } } }
  });
  storage.hc_images = { ['dishes/' + legacyId]: '/local/a.jpg' };
  storage.hc_eatlog = [{ id: 1, dishId: legacyId, name: '自加菜', priceCents: 1200, date: '2026-12-01' }];
  store.resetCache();
  upgrade(seed.version + 1, [{ id: legacyId, shopId: 2, name: '官方新菜', category: '推荐', price: 2000 }]);
  const kept = store.load().dishes.find((d) => d.name === '自加菜');
  assert(kept && kept.id >= store.CUSTOM_ID_BASE && kept.custom, 'custom dish survives an official id clash');
  assertEqual(store.dishById(legacyId).name, '官方新菜', 'official dish keeps its id after a clash');
  assert(store.load().cart[0].dishId === kept.id && store.load().cart[0].dishName === '自加菜', 'cart follows the moved custom dish');
  assert(store.getPrefs().favDishes[0] === kept.id && store.getPrefs().notes.dishes[kept.id] === '少盐', 'favorites and notes follow the moved custom dish');
  assertEqual(store.localImage('dishes', kept.id), '/local/a.jpg', 'local image follows the moved custom dish');
  assertEqual(store.loadEatLogs()[0].dishId, kept.id, 'eat log follows the moved custom dish');
  store.resetCache();
  assertEqual(store.load().dishes.filter((d) => d.name === '自加菜').length, 1, 'moved custom dish stays stable after reload');

  upgrade(seed.version + 2, [{ id: legacyId, shopId: 2, name: '官方新菜', category: '推荐', price: 2000 }, { id: legacyId + 1, shopId: 1, name: '自加菜', category: '推荐', price: 1200 }]);
  assertEqual(store.load().dishes.filter((d) => d.name === '自加菜').length, 1, 'a custom dish adopted by the official menu is not duplicated');
  assertEqual(store.load().cart[0].dishId, legacyId + 1, 'cart moves to the adopted official dish');

  resetStorage();
  storage.hc_data = { seedVersion: seed.version - 1, halls: seed.halls, shops: seed.shops.slice(0, -3), dishes: seed.dishes.slice(0, -50), cart: [], orders: [] };
  store.resetCache();
  assertEqual(store.load().shops.length, seed.shops.length, 'legacy upgrade shows newly added official shops');
  assertEqual(store.load().dishes.length, seed.dishes.length, 'legacy upgrade shows newly added official dishes');
  storage.hc_data = Object.assign({}, storage.hc_data, { removedShopIds: [seed.shops[0].id], removedDishIds: [seed.dishes[0].id] });
  store.resetCache();
  assert(store.shopById(seed.shops[0].id) && store.dishById(seed.dishes[0].id), 'items wrongly marked as removed by an earlier upgrade come back');

  fresh();
  const gone = store.addDish(1, '待删菜', '推荐', '', 1000);
  store.addToCart(gone, '', 1);
  store.setLocalImage('dishes', gone, '/local/b.jpg');
  store.savePrefs(Object.assign(store.getPrefs(), { favDishes: [gone] }));
  assert(!store.deleteDish(plain.id) && store.dishById(plain.id), 'official dishes cannot be deleted');
  assert(store.deleteDish(gone) && !store.dishById(gone), 'custom dish can be deleted');
  assert(!store.load().cart.length && !store.getPrefs().favDishes.length && !store.localImage('dishes', gone), 'deleting a custom dish clears its cart line, favorite and image');

  const shopImage = require('../utils/shop-image');
  assert(/noodle-mix/.test(shopImage.get('拉肠拌面', '')) && /baozi/.test(shopImage.get('北方面点', '')), 'specific noodle and pastry names win over the generic 面 rule');
}

async function testPageRegressions(seed) {
  const store = require('../utils/store');
  resetStorage();
  store.resetCache();
  store.init();
  store.load();
  require('../utils/likes').resetForTest();
  const listeners = [];
  const app = {
    globalData: { status: '', conflict: false },
    subscribe(fn) { listeners.push(fn); return () => listeners.splice(listeners.indexOf(fn), 1); },
    bumpCartBadge() {},
    notify() { listeners.slice().forEach((fn) => fn()); }
  };
  global.getApp = () => app;
  const added = { navigateTo(o) { added.url = o.url; }, showToast() {}, showLoading() {}, hideLoading() {}, vibrateShort() {} };
  Object.assign(wx, added);
  const plain = seed.dishes.find((d) => d.price && !d.sizes);
  const shop = store.shopById(plain.shopId);
  cloudHandler = (data) => {
    if (data.action === 'summary') return { ok: true, summary: { ['d:' + plain.id]: { up: 0, down: 9 } } };
    return { ok: true };
  };

  const profile = mountPage('pages/profile/profile.js');
  wx.navigateTo = (o) => { added.url = o.url; };
  profile.openMark(tapOn({ shopId: plain.shopId, dishId: plain.id, title: plain.name }));
  assert(added.url.indexOf('name=') < 0, 'favorite dish link does not pass the dish name as shop name');
  const shopPage = mountPage('pages/shop/shop.js', { shopId: String(plain.shopId), name: encodeURIComponent(plain.name) });
  assertEqual(shopPage.data.shopName, shop.name, 'shop title comes from the menu, not from the link');
  shopPage.refresh(true);

  const anchors = [];
  const rawSet = shopPage.setData;
  shopPage.setData = function (patch, cb) {
    if (patch.scrollInto !== undefined) anchors.push(patch.scrollInto);
    return rawSet.call(this, patch, cb);
  };
  const category = shopPage.data.categories[1];
  shopPage.setCategory(tapOn({ category }));
  shopPage.setCategory(tapOn({ category }));
  shopPage.setCategory(tapOn({ category: '全部' }));
  assertEqual(anchors.join(), 'cat0,,cat0,listTop', 'tapping the same category or 全部 scrolls again');
  assert(/id="listTop"/.test(fs.readFileSync(path.join(root, 'pages/shop/shop.wxml'), 'utf8')), 'shop list has a top anchor');

  shopPage.openDish({ detail: { id: plain.id } });
  shopPage.closeModal();
  shopPage.onHide();
  assert(!shopPage.data.modal && !shopPage.data.modalLeaving, 'sheet closing while the page hides is finished, not stuck');
  await wait(220);

  store.addToCart(plain.id, '', 2);
  const cart = mountPage('pages/cart/cart.js');
  let badge = 0;
  cart.getTabBar = () => ({ data: { selected: 1 }, setData() {}, syncCart() { badge = store.load().cart.reduce((n, l) => n + l.quantity, 0); } });
  cart.onShow();
  assertEqual(badge, 2, 'cart badge syncs on show');
  cart.adjust(tapOn({ dishid: plain.id, note: '', size: '', delta: -1 }));
  assertEqual(badge, 1, 'cart badge follows quantity changes on the cart page');
  cart.swipeDelete(tapOn({ dishid: plain.id, note: '', size: '', qty: 1 }));
  assertEqual(badge, 0, 'cart badge follows deletion on the cart page');
  cart.onHide();

  const search = mountPage('pages/search/search.js');
  for (const kw of ['猪', '猪脚']) {
    search.onSearch({ detail: { value: kw } });
    await wait(170);
  }
  assertEqual(search.data.recentSearches.length, 0, 'half-typed keywords are not remembered');
  search.onConfirm({ detail: { value: '猪脚饭' } });
  assertEqual(store.getPrefs().recentSearches.join(), '猪脚饭', 'confirmed keyword is remembered');
  const value = mountPage('pages/search/search.js', { tag: 'value' });
  await wait(20);
  assert(value._allResults.length && !value._allResults.some((x) => x.dishId === plain.id), '性价比高 drops dishes with more dislikes than likes');

  /* 长列表：滚到任意位置，屏幕内的段都必须展开 */
  let report = null;
  wx.createIntersectionObserver = () => ({
    relativeTo() { return this; },
    observe(selector, fn) { report = selector === '.chunk' ? fn : null; },
    disconnect() { report = null; }
  });
  const long = mountPage('pages/search/search.js', { price: 'lt10' });
  const hall = long.data.searchHalls.slice().sort((a, b) => b.count - a.count)[0];
  long.tapSearchHall({ detail: { hallId: hall.hallId }, currentTarget: { dataset: {} } });
  while (long.data.hasMore) long.loadMoreResults();
  assert(long.data.chunks.length > 4 && report, 'long result list is windowed and observes whole chunks');
  let blank = 0;
  for (let i = 0; i < long.data.chunks.length; i++) {
    if (i) report({ intersectionRatio: 0, dataset: { index: i - 1 } });
    if (!long.data.chunks.some((c) => c.visible)) blank += 1;
    report({ intersectionRatio: 0.05, dataset: { index: i } });
    if (!long.data.chunks[i].visible) blank += 1;
  }
  assertEqual(blank, 0, 'the chunk on screen is always rendered');
  assert(!long.data.chunks[0].visible, 'far chunks still collapse');
  delete wx.createIntersectionObserver;

  const stats = mountPage('pages/stats/stats.js');
  stats.openBudget();
  stats.onBudgetInput({ detail: { value: '600' } });
  stats.saveBudget();
  stats.setData({ range: 'week' });
  stats.openBudget();
  assertEqual(stats.data.budgetDraft, '', 'week budget does not inherit the month draft');
  stats.setData({ range: 'month' });
  stats.openBudget();
  assertEqual(stats.data.budgetDraft, '600', 'budget sheet shows the saved amount');
  if (stats._kpiCancel) stats._kpiCancel();

  const halls = mountPage('pages/halls/halls.js');
  halls.onShow();
  const before = halls.data.shops.length;
  const removed = store.shopsOfHall(halls.data.hallId)[0].id;
  const menu = {
    version: seed.version + 1, halls: seed.halls,
    shops: seed.shops.filter((s) => s.id !== removed), dishes: seed.dishes.filter((d) => d.shopId !== removed)
  };
  cloudHandler = (data) => (data.action === 'manifest' ? { ok: true, manifest: { version: menu.version } } : { ok: true, menu });
  let appDef;
  global.App = (d) => { appDef = d; };
  Object.assign(wx, { showShareMenu() {}, onNetworkStatusChange() {} });
  reload('../utils/menuSync');
  reload('../app');
  appDef.subscribe(() => app.notify());
  appDef.onLaunch();
  await wait(30);
  assertEqual(halls.data.shops.length, before - 1, 'home refreshes after a background menu update');
  halls.onHide();
  cloudHandler = null;
}

/** 用假的行和页面跑真实 swipe.wxs；page.selectComponent 与微信一致，只返回第一个匹配。 */
function testSwipeRows() {
  const mod = { exports: {} };
  new Function('module', fs.readFileSync(path.join(root, 'pages/cart/swipe.wxs'), 'utf8'))(mod);
  const swipe = mod.exports;
  const rows = [0, 1, 2].map((i) => {
    const state = {};
    const key = String(i);
    return { x: 0, getDataset: () => ({ ww: 390, key }), getState: () => state, setStyle(s) { this.x = Number(/-?\d+/.exec(s.transform)[0]); } };
  });
  const page = { selectComponent: () => rows[0], callMethod() {} };
  const drag = (row, from, to) => {
    const at = (x) => ({ instance: row, touches: [{ clientX: x, clientY: 300 }] });
    swipe.touchstart(at(from), page);
    swipe.touchmove(at(to), page);
    const during = row.x;
    swipe.touchend(at(to), page);
    return during;
  };
  drag(rows[2], 300, 200);
  assertEqual(rows.map((r) => r.x).join(), '0,0,-168', 'swiping a row moves that row, not the first one');
  assertEqual(drag(rows[2], 200, 230), -138, 'dragging an open row continues from its open position');
  assertEqual(rows[2].x, -168, 'a small drag back keeps the row open');
  drag(rows[2], 200, 300);
  assertEqual(rows[2].x, 0, 'dragging right closes the row');
  drag(rows[1], 300, 200);
  swipe.syncState({ seq: 1, keys: ['0', '1', '2'] }, { seq: 0, keys: ['0', '1', '2'] }, page, null);
  assert(rows[1].x === 0 && !rows[1].getState().open, 'rows close after 打卡已吃');
  const cartWxss = parseWxss(fs.readFileSync(path.join(root, 'pages/cart/cart.wxss'), 'utf8'));
  assert(!cartWxss.some((r) => r.selector === '.line.done' && r.decls.some((d) => d[0] === 'opacity')), 'eaten rows stay opaque so the actions underneath do not show through');
  assert(cartWxss.some((r) => !r.media && r.selector === '.swipe-act' && r.decls.some((d) => d[0] === 'width' && d[1] === '84px')), 'the two swipe actions fill the 168px swipe distance');
}

async function testSecondReview(seed) {
  const store = require('../utils/store');
  const likes = require('../utils/likes');
  const RealDate = Date;
  resetStorage();
  store.resetCache();
  store.init();
  store.load();
  likes.resetForTest();
  const plain = seed.dishes.find((d) => d.price && !d.sizes);
  cloudHandler = (data) => (data.action === 'summary' ? { ok: true, summary: { 's:1': { up: 5, down: 0 } } } : { ok: true });
  await likes.get('s:1');
  likes.vote('s:1', 1);
  await likes.flushNow();
  global.Date = class extends RealDate {
    constructor(...args) { if (args.length) super(...args); else super(RealDate.now() + 86400000); }
    static now() { return RealDate.now() + 86400000; }
  };
  cloudHandler = null;
  const nextDay = await likes.get('s:1');
  global.Date = RealDate;
  assertEqual(nextDay.up + '/' + nextDay.my, '6/0', 'yesterday vote stays in the total when the next day starts offline');
  likes.resetForTest();

  let observers = 0;
  wx.createIntersectionObserver = () => {
    observers += 1;
    return { relativeTo() { return this; }, observe() {}, disconnect() { observers -= 1; } };
  };
  cloudHandler = () => ({ ok: true, summary: {} });
  const mine = store.addDish(plain.shopId, '自加投票菜', '推荐', '', 900);
  const page = mountPage('pages/shop/shop.js', { shopId: String(plain.shopId) });
  page.onShow();
  page.onHide();
  page.onShow();
  assertEqual(observers, 1, 'category highlight keeps following the scroll after returning to the page');
  await wait(20);
  assert(page._likesData['d:' + plain.id] && !page._likesData['d:' + mine], 'custom dishes do not take part in shared votes');
  page.onFeedbackInput({ currentTarget: { dataset: { field: 'detail' } }, detail: { value: 'x' } });
  page.pickFeedbackDish(tapOn({ id: plain.id }));
  page.onFeedbackInput({ currentTarget: { dataset: { field: 'dishName' } }, detail: { value: '另一道菜' } });
  assertEqual(page.data.feedbackForm.dishId, 0, 'typing another dish name drops the previously picked dish');
  page.onHide();
  delete wx.createIntersectionObserver;

  const filters = require('../utils/filters');
  assert(!filters.matchTag({ id: 1, name: '葱花饼', category: '饼类', price: 500 }, { name: '酱香饼', description: '煎饼 · 糖水' }, 'drink'), 'shop description does not turn every dish into a drink');

  resetStorage();
  store.resetCache();
  store.init();
  const menuSync = reload('../utils/menuSync');
  cloudHandler = (data) => (data.action === 'manifest' ? { ok: true, manifest: { version: seed.version + 1 } } : { ok: false, error: '断网' });
  await menuSync.checkForUpdate({});
  const retry = await menuSync.checkForUpdate({});
  assert(!retry.skipped, 'a failed menu download does not start the cooldown');
  cloudHandler = null;
}

function testUiDetails(seed) {
  const store = require('../utils/store');
  resetStorage();
  store.resetCache();
  store.init();
  store.load();
  cloudHandler = () => ({ ok: true, summary: {} });
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const plain = seed.dishes.find((d) => d.price && !d.sizes);
  const shop = store.shopById(plain.shopId);
  const hall = store.hallById(shop.hallId);

  const page = mountPage('pages/shop/shop.js', { shopId: String(plain.shopId) });
  page.refresh(true);
  page.openDishMenu({ detail: { id: plain.id } });
  assertEqual(page.data.dishMenu.name, plain.name, 'dish menu opens for the tapped dish');
  page.menuMark(tapOn({ mark: 'fav' }));
  page.onHide();
  assert(store.getPrefs().favDishes.indexOf(plain.id) >= 0 && !page.data.dishMenu, 'favoriting from the dish menu saves and closes it');
  assertEqual(page.findDish(plain.id).mark, 'fav', 'the dish card shows the new mark without a full refresh');
  page.openDishMenu({ detail: { id: plain.id } });
  page.menuNote();
  page.onNoteInput({ detail: { value: '少盐' } });
  page.saveNote();
  assertEqual(store.getPrefs().notes.dishes[plain.id], '少盐', 'note can be written from the dish menu');
  page.openDishMenu({ detail: { id: plain.id } });
  assert(page.data.dishMenu.mark === 'fav' && page.data.dishMenu.note === '少盐' && !page.data.dishMenu.custom, 'dish menu reflects saved mark and note');
  const share = page.onShareAppMessage({ from: 'button', target: { dataset: { dishId: plain.id } } });
  assert(share.path.indexOf('dishId=' + plain.id) > 0, 'sharing from the dish menu links to the dish');
  page.onHide();

  const shopWxml = read('pages/shop/shop.wxml');
  assertEqual((shopWxml.match(/\{\{shopName\}\}/g) || []).length, 1, 'shop name appears once');
  assert(/open-type="share" data-dish-id="\{\{dishMenu\.id\}\}"/.test(shopWxml), 'dish menu keeps a native share button');
  const dishWxml = read('components/dish-row/index.wxml');
  assert(/wx:if="\{\{description\}\}"/.test(dishWxml) && !/description \|\| category/.test(dishWxml), 'dish card does not repeat the category as description');

  store.addToCart(plain.id, '', 2);
  const cart = mountPage('pages/cart/cart.js');
  cart.refresh(true);
  assert(cart.data.groups[0].where.indexOf(hall.name) === 0, 'cart shows which hall the shop is in');
  assertEqual(cart.data.todoText, '¥' + (plain.price * 2 / 100).toFixed(2), 'cart shows the amount still to eat');
  store.toggleCartDone(plain.id, '', '');
  cart.refresh(true);
  assertEqual(cart.data.todoText, '', 'eaten dishes leave the remaining amount');
  assert(!/disabled="\{\{!doneCount\}\}"/.test(read('pages/cart/cart.wxml')), 'clear button is hidden instead of looking tappable');

  const profile = mountPage('pages/profile/profile.js');
  for (let i = 0; i < 4; i++) profile.tapVersion();
  assert(!profile.data.showTools, 'maintainer tools stay hidden by default');
  profile.tapVersion();
  assert(profile.data.showTools, 'five taps on the version reveal maintainer tools');
  assert(/查看结果/.test(read('components/shop-card/index.wxml')) && /variant="hall"/.test(read('pages/search/search.wxml')), 'search hall cards say they lead to results');

  const luminance = (hex) => [1, 3, 5].map((i) => parseInt(hex.substr(i, 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const secondary = /--text-secondary:\s*(#[0-9A-Fa-f]{6})/.exec(read('app.wxss'))[1];
  const page0 = luminance('#F6F7F9');
  assert((page0 + 0.05) / (luminance(secondary) + 0.05) >= 4.5, 'secondary text keeps 4.5:1 contrast on the page background');
  wxssFiles().forEach((file) => {
    const css = read(file);
    assert(!/#7C867E|#A8B0A8/i.test(css), file + ' does not use the old low-contrast greys');
    parseWxss(css).forEach((r) => r.decls.filter((d) => d[0] === 'font-size').forEach((d) => {
      const rpx = /^([\d.]+)rpx$/.exec(d[1]);
      const px = /^([\d.]+)px$/.exec(d[1]);
      assert(!(rpx && Number(rpx[1]) < 20) && !(px && Number(px[1]) < 11), file + ' ' + r.selector + ' text is not smaller than 20rpx / 11px');
    }));
  });
  cloudHandler = null;
}

function testFinalReview(seed) {
  const store = require('../utils/store');
  /* v142 的整包存储：自加菜没有 custom 标记，编号会被后来的官方菜占用 */
  const released = 3425;
  const clash = seed.dishes.find((d) => d.id === released + 1);
  assert(clash, 'fixture: the current menu uses the id right after the v142 maximum');
  resetStorage();
  storage.hc_data = {
    seedVersion: 142,
    halls: seed.halls,
    shops: seed.shops.filter((s) => s.id <= 188).concat([{ id: 168, hallId: 3, name: '已下架的店', floor: 2 }]),
    dishes: seed.dishes.filter((d) => d.id <= released).concat([{ id: released + 1, shopId: 1, name: '旧自加菜', category: '推荐', price: 990 }]),
    cart: [{ dishId: released + 1, shopId: 1, dishName: '旧自加菜', price: 990, quantity: 1, note: '', size: '' }],
    orders: []
  };
  store.resetCache();
  const d = store.load();
  assert(d.dishes.some((x) => x.name === '旧自加菜' && x.custom), 'unmarked custom dish from an old release survives the upgrade');
  assertEqual(d.cart[0].dishName, '旧自加菜', 'cart keeps pointing at the old custom dish');
  assertEqual(store.dishById(clash.id).name, clash.name, 'official dish keeps the contested id');
  assert(!d.shops.some((s) => s.name === '已下架的店'), 'shops retired by the menu do not linger as custom shops');

  const filters = require('../utils/filters');
  assert(seed.shops.some((s) => /已闭店/.test(s.name)) && !filters.buildRandomPool(d, store.getPrefs(), {}).some((x) => /已闭店/.test(x.shopName)), 'random pick skips closed shops');
  const share = require('../utils/share');
  assertEqual(share.shopSharePath(1, store.CUSTOM_ID_BASE), '/pages/shop/shop?id=1', 'sharing a custom dish links to the shop only');

  const shopWxml = fs.readFileSync(path.join(root, 'pages/shop/shop.wxml'), 'utf8');
  assert(/wx:if="\{\{!shopMissing\}\}" class="shop-head/.test(shopWxml), 'a missing shop offers no actions to add or mark');

  /* 组件里的类名不在页面样式里重复定义，否则外观取决于样式加载顺序 */
  const simple = (file) => parseWxss(fs.readFileSync(path.join(root, file), 'utf8')).filter((r) => /^\.[\w-]+$/.test(r.selector)).map((r) => r.selector);
  [['pages/halls/halls.wxss', 'shop-card'], ['pages/shops/shops.wxss', 'shop-card'], ['pages/search/search.wxss', 'shop-card'], ['pages/shop/shop.wxss', 'dish-row']].forEach(([page, comp]) => {
    const own = simple('components/' + comp + '/index.wxss');
    const both = simple(page).filter((c) => own.indexOf(c) >= 0 && c !== '.share-mini');
    assertEqual(both.join(' '), '', page + ' does not restyle ' + comp);
  });
}

async function testAuditFixes(seed) {
  const store = require('../utils/store');
  const stats = require('../utils/stats');
  const likes = require('../utils/likes');
  const filters = require('../utils/filters');
  const share = require('../utils/share');
  const schema = require('../utils/menuSchema');
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const fresh = () => { resetStorage(); store.resetCache(); store.init(); store.load(); };
  const plain = seed.dishes.find((d) => d.price && !d.sizes);

  /* 1. 取消打勾：记录已被统计页删掉时，不能回退误删更早的同菜记录 */
  fresh();
  store.changeCartQuantity(plain.id, '', 1);
  store.toggleCartDone(plain.id, '', '');
  const firstLogId = store.load().cart[0].eatLogId;
  store.clearDoneCartLines();
  store.changeCartQuantity(plain.id, '', 1);
  store.toggleCartDone(plain.id, '', '');
  const secondLogId = store.load().cart[0].eatLogId;
  assert(firstLogId && secondLogId && firstLogId !== secondLogId, 'two meals of the same dish keep distinct eat logs');
  store.deleteEatLog(secondLogId);
  store.toggleCartDone(plain.id, '', '');
  const keptLogs = store.loadEatLogs();
  assertEqual(keptLogs.length, 1, 'unchecking after the current log was deleted does not wipe history');
  assertEqual(keptLogs[0].id, firstLogId, 'the earlier meal record stays after a stale eatLogId uncheck');

  fresh();
  store.changeCartQuantity(plain.id, '', 1);
  store.toggleCartDone(plain.id, '', '');
  const live = store.load().cart[0];
  delete live.eatLogId;
  store.toggleCartDone(plain.id, '', '');
  assertEqual(store.loadEatLogs().length, 0, 'legacy lines without eatLogId still uncheck by dish/note/size');

  /* 2. 底部弹层手势与滚动状态 */
  const sheetWxs = read('components/bottom-sheet/sheet.wxs');
  const sheetWxml = read('components/bottom-sheet/index.wxml');
  const sheetJs = read('components/bottom-sheet/index.js');
  assert(/dy > MIN_DISMISS_DY && v > MIN_DISMISS_V/.test(sheetWxs) || /dy > 32/.test(sheetWxs), 'sheet dismiss requires a minimum downward drag');
  assert(/transition:\s*'none'/.test(sheetWxs), 'sheet touchstart clears leftover snap transition');
  assert(/touchcancel/.test(sheetWxs) && /catchtouchcancel="\{\{sheet\.touchcancel\}\}"/.test(sheetWxml), 'sheet resets drag state on touchcancel');
  assert(/atTop/.test(sheetJs) && /data-at-top="\{\{atTop\}\}"/.test(sheetWxml), 'sheet tracks only the at-top boundary');
  assert(!/innerScrollTop/.test(sheetJs) && !/innerScrollTop/.test(sheetWxml), 'sheet no longer setData scrollTop on every frame');

  const sheetMod = { exports: {} };
  new Function('module', 'getDate', sheetWxs)(sheetMod, () => ({ getTime: () => Date.now() }));
  const sheet = sheetMod.exports;
  let dismissed = 0;
  const panel = { style: {}, setStyle(s) { Object.assign(this.style, s); } };
  const mask = { style: {}, setStyle(s) { Object.assign(this.style, s); } };
  const sheetIns = {
    selectComponent(sel) { return sel === '.sheet-panel' ? panel : mask; },
    callMethod(name) { if (name === 'onWxsDismiss') dismissed += 1; }
  };
  const sheetEvent = (y, t) => ({
    instance: { getDataset: () => ({ atTop: true }) },
    touches: [{ clientY: y }],
    timeStamp: t
  });
  sheet.touchstart(sheetEvent(100), sheetIns);
  sheet.touchmove(sheetEvent(108), sheetIns);
  sheet.touchend(sheetEvent(108), sheetIns);
  assertEqual(dismissed, 0, 'a quick micro-drag does not dismiss the sheet');
  sheet.touchstart(sheetEvent(100), sheetIns);
  sheet.touchmove(sheetEvent(200), sheetIns);
  sheet.touchend(sheetEvent(200), sheetIns);
  assertEqual(dismissed, 1, 'a long downward drag still dismisses the sheet');
  sheet.touchstart(sheetEvent(100), sheetIns);
  sheet.touchcancel(sheetEvent(100), sheetIns);
  assertEqual(panel.style.transform, 'translateY(0px)', 'touchcancel snaps the sheet back');

  /* 3. 清单打勾热区：content-box 不能再被 border-box 覆盖 */
  const checkRule = parseWxss(read('pages/cart/cart.wxss')).find((r) => !r.media && r.selector === '.check');
  const sizing = (checkRule ? checkRule.decls.filter((d) => d[0] === 'box-sizing').map((d) => d[1]) : []);
  assert(sizing.length && sizing[sizing.length - 1] === 'content-box', 'cart .check keeps content-box so the checkmark is not clipped');
  assert(sizing.indexOf('border-box') < 0, 'cart .check does not override box-sizing back to border-box');

  /* 4. 搜索加载更多只追加本页，不整表重发 */
  const searchSrc = read('pages/search/search.js');
  const loadMoreFn = searchSrc.slice(searchSrc.indexOf('loadMoreResults()'), searchSrc.indexOf('onReachBottom()'));
  assert(/results\[' \+ \(start \+ i\)/.test(loadMoreFn), 'load-more still patches only the new result rows');
  assert(!/applyRendered\(/.test(loadMoreFn), 'load-more does not resend the full results payload');

  /* 5. 用户态写入不重建菜单索引；已校验远程菜单不再重复 validateMenu */
  fresh();
  store.ensureSearchIndex();
  const searchRows = store.getIndex().searchRows;
  assert(searchRows && searchRows.length, 'search rows exist before a cart write');
  store.changeCartQuantity(plain.id, '', 1);
  assert(store.getIndex().searchRows === searchRows, 'cart save keeps the existing search index');
  store.savePrefs(store.getPrefs());
  assert(store.getIndex().searchRows === searchRows, 'prefs save keeps the existing search index');
  store.addDish(plain.shopId, '索引失效菜', '推荐', '', 800);
  assert(!store.searchIndexReady(), 'menu mutation rebuilds the dish index');
  assert(/pickActiveMenu\(seed, readRemoteMenu\(\), true\)/.test(read('utils/store.js')), 'cached remote menu skips a second full validateMenu');
  assertEqual(schema.pickActiveMenu(seed, Object.assign({}, seed, { version: seed.version + 1 }), true).source, 'remote', 'already-validated remote menu can be picked without revalidation');

  /* 6. 云菜单 manifest 只取 version/updatedAt */
  assert(/\.field\(\{\s*version:\s*true,\s*updatedAt:\s*true\s*\}\)/.test(read('cloudfunctions/menu/index.js')), 'menu manifest reads only version metadata');

  /* 7. 隔夜未上报的离线票不能占用今天的额度 */
  resetStorage();
  likes.resetForTest();
  cloudCalls.length = 0;
  cloudHandler = (data) => (data.action === 'summary' ? { ok: true, summary: {} } : { ok: true });
  wx.setStorageSync('hc_likes_pending', { day: '2020-01-01', votes: { 's:9': 1 } });
  likes.resetForTest();
  await likes.flushNow();
  assert(!cloudCalls.some((c) => c.action === 'vote'), 'stale pending votes from a previous day are dropped on flush');
  likes.vote('s:9', 1);
  await likes.flushNow();
  assert(cloudCalls.some((c) => c.action === 'vote' && (c.votes || []).some((v) => v.target === 's:9')), 'today vote still flushes after stale pending is dropped');
  const pendingStored = wx.getStorageSync('hc_likes_pending');
  assert(pendingStored && pendingStored.day && pendingStored.votes, 'pending votes persist with the local date');

  /* 8. 零花费日趋势柱高度为 0 */
  const now = new Date(2026, 11, 29);
  const month = stats.buildStatsView([{
    id: 1, date: '2026-12-29', ts: 1, name: '猪脚饭', shopName: '烧腊', hallName: '荷园', priceCents: 1800, rating: 0
  }], { range: 'month', year: 2026, month: 12, now });
  assert(month.trend.some((b) => b.spendCents === 0 && b.pct === 0), 'zero-spend days keep pct 0');
  assert(month.trend.some((b) => b.spendCents > 0 && b.pct >= 8), 'positive-spend days keep a minimum visible bar');

  /* 9. 滚动监听时「全部」和当前分类不会同时高亮 */
  assert(/category === '全部' \? \(spyCategory \|\| '全部'\) : category\) === item/.test(read('pages/shop/shop.wxml')), 'scroll-spy highlights only the active category chip');

  /* 10. 随机池按店铺 O(1) 查找；搜索装饰一次读取偏好 */
  const filterSrc = read('utils/filters.js');
  assert(/shopById\[dish\.shopId\]/.test(filterSrc), 'randomizer looks up shops in O(1)');
  assert(/\(d\.dishes \|\| \[\]\)\.forEach\(\(dish\) => \{\s*const shop = shopById\[dish\.shopId\]/.test(filterSrc), 'randomizer walks dishes once and resolves the shop by id');
  const pool = filters.buildRandomPool(store.load(), store.getPrefs(), { now, logs: [] });
  assert(pool.length > 0 && pool.every((x) => store.shopById(x.shopId)), 'randomizer pool still resolves real shops');
  assert(/decorateList\(list\) \{\s*const prefs = store\.getPrefs\(\);/.test(searchSrc), 'search decoration normalizes prefs once per list');

  /* 11-15 源码与行为回归 */
  const statsJs = read('pages/stats/stats.js');
  assert(/onHide\(\) \{\s*this\._hidden = true;\s*this\.stopKpis\(\);/.test(statsJs), 'stats snaps KPI tweens on hide');
  assert(/onUnload\(\) \{\s*this\._unloaded = true;/.test(statsJs) && /this\._kpiCancel\(\)/.test(statsJs), 'stats cancels KPI tweens on unload without relying on a live page');
  assert(/kpiSpendText:[\s\S]*kpiTimes:[\s\S]*kpiAvgText:[\s\S]*kpiDailyText:/.test(statsJs), 'stats batches the four KPI values into one setData');
  assert(/clearBudget\(\) \{[\s\S]*keyboardHeight: 0/.test(statsJs), 'clearing the budget resets keyboard height');

  const feedback = require('../utils/feedback');
  assert(!feedback.validateFeedback({ type: '其他信息纠错', shopId: 0, shopName: '店', detail: 'x' }).ok, 'client rejects non-positive shopId');
  assert(!feedback.validateFeedback({ type: '其他信息纠错', shopId: 1.5, shopName: '店', detail: 'x' }).ok, 'client rejects non-integer shopId');
  assert(feedback.validateFeedback({
    type: '价格有误/涨价', shopId: 1, shopName: '店', dishName: '汤粉', suggestedPrice: ' 1400 ', detail: '涨价'
  }).ok, 'whitespace around a fen price is trimmed before parse');
  assert(/String\(f\.priceYuan[\s\S]*trim\(\)/.test(read('pages/shop/shop.js')), 'shop feedback trims whitespace-only price input');
  assert(/menu_feedback'\)\.add/.test(read('cloudfunctions/feedback/index.js')), 'feedback insert stays next to the rate-limit write');
  const feedbackFnSrc = read('cloudfunctions/feedback/index.js');
  const txBlock = feedbackFnSrc.slice(feedbackFnSrc.indexOf('const run = async'), feedbackFnSrc.indexOf('const gated'));
  assert(/menu_feedback_rate/.test(txBlock) && /menu_feedback'\)\.add/.test(txBlock), 'feedback insert runs inside the rate-limit transaction');

  const cartWxml = read('pages/cart/cart.wxml');
  assert(/bindtouchcancel="\{\{swipe\.touchcancel\}\}"/.test(cartWxml), 'cart swipe resets on touchcancel');
  const swipeMod = { exports: {} };
  new Function('module', read('pages/cart/swipe.wxs'))(swipeMod);
  const swipe = swipeMod.exports;
  const rows = [0, 1].map((i) => {
    const state = {};
    const key = String(i);
    return { x: 0, getDataset: () => ({ ww: 390, key }), getState: () => state, setStyle(s) { this.x = Number(/-?\d+/.exec(s.transform)[0]); } };
  });
  const page = { selectComponent: () => rows[0], callMethod() {} };
  const drag = (row, from, to) => {
    const at = (x) => ({ instance: row, touches: [{ clientX: x, clientY: 300 }] });
    swipe.touchstart(at(from), page);
    swipe.touchmove(at(to), page);
    swipe.touchend(at(to), page);
  };
  drag(rows[0], 300, 200);
  drag(rows[1], 300, 200);
  assert(rows[0].x === 0 && rows[1].x === -168, 'opening a second swipe row closes the previous one');
  swipe.touchstart({ instance: rows[1], touches: [{ clientX: 200, clientY: 300 }] }, page);
  swipe.touchmove({ instance: rows[1], touches: [{ clientX: 260, clientY: 300 }] }, page);
  swipe.touchcancel({ instance: rows[1], touches: [{ clientX: 260, clientY: 300 }] }, page);
  assertEqual(rows[1].x, -168, 'touchcancel restores the swipe row to its open or closed rest state');

  assertEqual(share.shopSharePath(store.CUSTOM_ID_BASE, 1), share.HALLS_PATH, 'sharing a custom shop falls back to the halls page');
  assertEqual(share.shopSharePath(1, 2, { custom: true }), share.HALLS_PATH, 'custom:true shops also avoid unreachable deep links');
  assertEqual(share.localShopShareTitle().indexOf('华农食堂') >= 0, true, 'custom shop share uses a clear fallback title');

  fresh();
  const official = seed.shops[0];
  assert(!store.deleteShop(official.id) && store.shopById(official.id), 'built-in shops cannot be deleted');
  const customShop = store.addShop(1, '可删试验店', '', 1);
  assert(store.deleteShop(customShop) && !store.shopById(customShop), 'custom shops can still be deleted');
  assert(/finally \{\s*this\._adding = false;/.test(read('pages/shop/shop.js')), 'quickAdd releases its busy lock in finally');
  assert(/\.page \.card \+ \.card/.test(read('pages/profile/profile.wxss')), 'profile cards keep vertical spacing');
  assert(!/seedText/.test(read('pages/profile/profile.js')), 'export copies the seed payload without pushing it through setData');

  /* 云函数：非法 shopId 与空白价格 */
  const db = createMemoryDb();
  const sdk = {
    DYNAMIC_CURRENT_ENV: 'test',
    init() {},
    database() { return db; },
    getWXContext() { return { OPENID: 'openid-audit-feedback' }; }
  };
  const orig = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'wx-server-sdk') return sdk;
    return orig.apply(this, arguments);
  };
  let feedbackFn;
  try {
    feedbackFn = reload('../cloudfunctions/feedback/index');
  } finally {
    Module._load = orig;
  }
  const badShop = await feedbackFn.main({
    action: 'submit', type: '其他信息纠错', shopId: -3, shopName: '店', detail: '说明文字'
  });
  assert(!badShop.ok, 'feedback cloud function rejects negative shopId');
  const nanShop = await feedbackFn.main({
    action: 'submit', type: '其他信息纠错', shopId: 'abc', shopName: '店', detail: '说明文字'
  });
  assert(!nanShop.ok, 'feedback cloud function rejects NaN shopId');
  const blankPrice = await feedbackFn.main({
    action: 'submit', type: '价格有误/涨价', shopId: 1, shopName: '店', dishName: '汤粉',
    suggestedPrice: '   ', detail: '现场涨价'
  });
  assert(!blankPrice.ok, 'whitespace-only suggested price is rejected');

  db.tables.menu_hot = [{ _id: 'current', version: 200, updatedAt: 9, menu: { huge: true } }];
  Module._load = function (request, parent, isMain) {
    if (request === 'wx-server-sdk') return sdk;
    return orig.apply(this, arguments);
  };
  let menuFn;
  try {
    menuFn = reload('../cloudfunctions/menu/index');
  } finally {
    Module._load = orig;
  }
  const man = await menuFn.main({ action: 'manifest' });
  assert(man.ok && man.manifest.version === 200 && man.manifest.updatedAt === 9, 'manifest returns version metadata');
  assert(man.manifest.menu === undefined, 'manifest payload does not include the full menu document');

  cloudHandler = null;
}

async function testPostAuditFixes(seed) {
  const store = require('../utils/store');
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const yuanCents = (text) => {
    const n = parseFloat(String(text || '').replace(/[¥,\s]/g, ''));
    return isFinite(n) ? Math.round(n * 100) : 0;
  };
  const pad = (n) => (n < 10 ? '0' + n : '' + n);
  const today = new Date();
  const todayKey = today.getFullYear() + '-' + pad(today.getMonth() + 1) + '-' + pad(today.getDate());

  /* 1. 统计 KPI：中途离开要落到终值；切时段要从当前屏幕值接着播 */
  resetStorage();
  store.resetCache();
  store.init();
  store.load();
  const monthLogs = [];
  for (let i = 0; i < 40; i++) {
    monthLogs.push({
      id: i + 1, date: todayKey, ts: i + 1, name: '猪脚饭', shopName: '烧腊',
      hallName: '荷园', priceCents: 1500, rating: 0
    });
  }
  monthLogs.push({
    id: 41, date: today.getFullYear() + '-' + pad(today.getMonth() + 1) + '-01',
    ts: 0, name: '云吞面', shopName: '云吞', hallName: '芷园', priceCents: 2000, rating: 0
  });
  wx.setStorageSync('hc_eatlog', monthLogs);

  const stats = mountPage('pages/stats/stats.js');
  stats.onShow();
  assert(!!stats._kpiCancel, 'stats starts a KPI tween on show');
  assert(stats.data.kpiSpendText !== stats.data.kpis.spendText || stats.data.kpiTimes !== stats.data.kpis.times,
    'KPI text is still interpolating after the first tween frame');
  stats.onHide();
  assertEqual(stats.data.kpiSpendText, stats.data.kpis.spendText, 'hiding stats snaps spend to the true KPI');
  assertEqual(stats.data.kpiTimes, stats.data.kpis.times, 'hiding stats snaps times to the true KPI');
  assertEqual(stats.data.kpiAvgText, stats.data.kpis.avgMealText, 'hiding stats snaps average meal spend');
  assertEqual(stats.data.kpiDailyText, stats.data.kpis.dailyAvgText, 'hiding stats snaps daily average spend');
  assert(!stats._kpiCancel, 'hiding stats clears the KPI tween handle');
  stats.onShow();
  assertEqual(stats.data.kpiSpendText, stats.data.kpis.spendText, 'returning to stats never shows a frozen intermediate spend');
  assertEqual(stats.data.kpiTimes, stats.data.kpis.times, 'returning to stats never shows a frozen intermediate count');
  stats.onUnload();

  const statsSwitch = mountPage('pages/stats/stats.js');
  statsSwitch.onShow();
  const midSpend = statsSwitch._kpiSpend;
  const midTimes = statsSwitch._kpiTimes;
  const midText = statsSwitch.data.kpiSpendText;
  assert(midSpend < statsSwitch.data.kpis.spendCents, 'mid-tween spend stays below the month target');
  statsSwitch.setRange(tapOn({ range: 'week' }));
  assert(Math.abs(yuanCents(statsSwitch.data.kpiSpendText) - yuanCents(midText)) < 200,
    'switching period mid-tween starts from the currently displayed spend');
  assert(Math.abs((statsSwitch._kpiSpend || 0) - midSpend) < 200,
    'switching period mid-tween keeps the tracked spend near the on-screen value');
  assert(Math.abs((statsSwitch._kpiTimes || 0) - midTimes) < 2,
    'switching period mid-tween keeps the tracked times near the on-screen value');
  statsSwitch.onUnload();

  const deferPage = (page) => {
    const raw = page.setData.bind(page);
    const pending = [];
    page.setData = function (patch, cb) {
      raw(patch);
      if (typeof cb === 'function') pending.push(cb);
    };
    page.flushSetData = function () {
      while (pending.length) pending.shift().call(page);
    };
    page.pendingSetData = pending;
    return page;
  };

  const statsHide = deferPage(mountPage('pages/stats/stats.js'));
  statsHide.onShow();
  assert(!statsHide._kpiCancel, 'deferred stats refresh has not started the KPI tween yet');
  statsHide.onHide();
  statsHide.flushSetData();
  assert(!statsHide._kpiCancel, 'a refresh callback after onHide does not start a KPI tween');
  assertEqual(statsHide.data.kpiSpendText, statsHide.data.kpis.spendText, 'hidden stats still snap to the final spend');
  assertEqual(statsHide.data.kpiTimes, statsHide.data.kpis.times, 'hidden stats still snap to the final times');

  const statsUnload = deferPage(mountPage('pages/stats/stats.js'));
  statsUnload.onShow();
  statsUnload.onUnload();
  let unloadWrites = 0;
  const unloadRaw = statsUnload.setData.bind(statsUnload);
  statsUnload.setData = function (patch, cb) {
    unloadWrites += 1;
    return unloadRaw(patch, cb);
  };
  statsUnload.flushSetData();
  assertEqual(unloadWrites, 0, 'an unloaded stats refresh callback does not call setData');
  assert(!statsUnload._kpiCancel, 'an unloaded stats refresh callback does not start a KPI tween');

  /* 2. 搜索加载更多：延迟 setData 回调在换食堂或返回时必须丢弃 */
  resetStorage();
  store.resetCache();
  store.init();
  store.load();
  const deferSetData = (page) => {
    const raw = page.setData.bind(page);
    const pending = [];
    page.setData = function (patch, cb) {
      raw(patch);
      if (typeof cb === 'function') pending.push(cb);
    };
    page.flushSetData = function () {
      while (pending.length) pending.shift().call(page);
    };
    page.flushOneSetData = function () {
      if (pending.length) pending.shift().call(page);
    };
    page.pendingSetData = pending;
    return page;
  };
  const search = deferSetData(mountPage('pages/search/search.js'));
  search.doSearch('肉');
  search.flushSetData();
  const bigHalls = search.data.searchHalls.filter((h) => h.count > 40).sort((a, b) => b.count - a.count);
  assert(bigHalls.length >= 2, '肉 matches at least two halls with more than one page');
  const hallA = bigHalls[0];
  const hallB = bigHalls[1];
  search.tapSearchHall({ detail: { hallId: hallA.hallId }, currentTarget: { dataset: {} } });
  search.flushSetData();
  assertEqual(search.data.results.length, 40, 'opening a large hall renders the first page');
  search.loadMoreResults();
  search.tapSearchHall({ detail: { hallId: hallB.hallId }, currentTarget: { dataset: {} } });
  search.flushSetData();
  assertEqual(search.data.selHallName, hallB.hallName, 'switching halls keeps the newly opened hall');
  assert(search.data.results.length > 0 && search.data.results.every((x) => x.hallId === hallB.hallId),
    'deferred load-more does not mix dishes from the previous hall');
  assertEqual(search.data.results.length, Math.min(40, hallB.count), 'switched hall still shows only its own first page');
  assert(!search.data.loadingMore, 'aborted load-more clears the loadingMore flag');

  search.backToSearchHalls();
  search.flushSetData();
  search.tapSearchHall({ detail: { hallId: hallA.hallId }, currentTarget: { dataset: {} } });
  search.flushSetData();
  search.loadMoreResults();
  search.backToSearchHalls();
  search.flushSetData();
  assertEqual(search.data.searchStep, 'halls', 'going back during load-more returns to the hall list');
  assertEqual(search.data.results.length, 0, 'going back during load-more does not append leftover dishes');
  assert(!search.data.loadingMore, 'going back during load-more clears loadingMore');

  search.tapSearchHall({ detail: { hallId: hallA.hallId }, currentTarget: { dataset: {} } });
  search.flushSetData();
  search.loadMoreResults();
  const staleLoad = search.pendingSetData.shift();
  search.tapSearchHall({ detail: { hallId: hallB.hallId }, currentTarget: { dataset: {} } });
  search.flushSetData();
  search.loadMoreResults();
  assert(search.data.loadingMore, 'the newly opened hall can start its own load-more');
  staleLoad.call(search);
  assert(search.data.loadingMore, 'a stale load-more callback does not clear the newer hall load');
  assert(search.data.results.every((x) => x.hallId === hallB.hallId), 'the newer hall load is still scoped to the current hall');
  search.flushSetData();
  assert(!search.data.loadingMore, 'the current hall load-more finishes and clears loadingMore');
  assert(search.data.results.length > 40 && search.data.results.every((x) => x.hallId === hallB.hallId),
    'the current hall still appends only its own next page');

  /* 3. 清单删除 / 清理要递增 swipeSeq，并清掉失效的 openRow */
  const cartWxml = read('pages/cart/cart.wxml');
  assert(/prop="\{\{swipeState\}\}" change:prop="\{\{swipe\.syncState\}\}"/.test(cartWxml),
    'cart keeps swipe sync on the always-mounted outer container');
  assert(/data-key="\{\{item\.lineKey\}\}"/.test(cartWxml), 'cart rows expose lineKey for WXS open-row tracking');
  assert(!/try\s*\{/.test(read('pages/cart/swipe.wxs')) && !/try\s*\{/.test(read('components/bottom-sheet/sheet.wxs')),
    'WXS modules do not use try/catch');

  resetStorage();
  store.resetCache();
  store.init();
  store.load();
  const plain = seed.dishes.find((d) => d.price && !d.sizes);
  const other = seed.dishes.find((d) => d.price && !d.sizes && d.id !== plain.id);
  store.addToCart(plain.id, '', 1);
  store.addToCart(other.id, '', 1);
  wx.showToast = wx.showToast || function () {};
  const cart = mountPage('pages/cart/cart.js');
  cart.refresh(true);
  const seqBeforeDelete = cart.data.swipeSeq;
  cart.swipeDelete(tapOn({ dishid: plain.id, note: '', size: '', qty: 1 }));
  assertEqual(cart.data.swipeSeq, seqBeforeDelete + 1, 'swipeDelete increments swipeSeq');
  assert(cart.data.swipeState.keys.indexOf(plain.id + '::') < 0, 'deleted lineKey leaves swipeState');
  store.toggleCartDone(other.id, '', '');
  cart.refresh(true);
  const seqBeforeClear = cart.data.swipeSeq;
  cart.clearDone();
  assertEqual(cart.data.swipeSeq, seqBeforeClear + 1, 'clearDone increments swipeSeq');
  assertEqual((cart.data.swipeState.keys || []).length, 0, 'clearing the last eaten row publishes an empty key list');

  store.addToCart(plain.id, '', 1);
  cart.refresh(true);
  const seqBeforeZero = cart.data.swipeSeq;
  cart.adjust(tapOn({ dishid: plain.id, note: '', size: '', delta: -1 }));
  assertEqual(cart.data.swipeSeq, seqBeforeZero + 1, 'reducing quantity to 0 bumps swipeSeq');
  assertEqual((cart.data.swipeState.keys || []).length, 0, 'quantity-to-0 removes the lineKey from swipeState');

  const swipeMod = { exports: {} };
  new Function('module', read('pages/cart/swipe.wxs'))(swipeMod);
  const swipe = swipeMod.exports;
  const rows = [0, 1].map((i) => {
    const state = {};
    const key = String(i);
    return { x: 0, getDataset: () => ({ ww: 390, key }), getState: () => state, setStyle(s) { this.x = Number(/-?\d+/.exec(s.transform)[0]); } };
  });
  const page = { selectComponent: () => rows[0], callMethod() {} };
  const drag = (row, from, to) => {
    const at = (x) => ({ instance: row, touches: [{ clientX: x, clientY: 300 }] });
    swipe.touchstart(at(from), page);
    swipe.touchmove(at(to), page);
    swipe.touchend(at(to), page);
  };
  drag(rows[0], 300, 200);
  assertEqual(rows[0].x, -168, 'first cart row opens before it is deleted');
  rows[0].getState = () => { throw new Error('detached'); };
  rows[0].setStyle = () => { throw new Error('detached'); };
  let staleThrew = false;
  try {
    swipe.syncState({ seq: 2, keys: ['1'] }, { seq: 1, keys: ['0', '1'] }, page, null);
  } catch (err) { staleThrew = true; }
  assert(!staleThrew, 'syncState drops a removed open row without touching the detached node');
  try { drag(rows[1], 300, 200); } catch (err) { staleThrew = true; }
  assert(!staleThrew, 'opening another row after a deleted swipe row does not touch the stale node');
  assertEqual(rows[1].x, -168, 'the next cart row still opens after openRow went stale');
  swipe.syncState({ seq: 3, keys: ['1'] }, { seq: 2, keys: ['1'] }, page, null);
  assertEqual(rows[1].x, 0, 'swipeState seq change still retracts the live row');
  drag(rows[1], 300, 200);
  rows[1].getState = () => { throw new Error('detached'); };
  rows[1].setStyle = () => { throw new Error('detached'); };
  staleThrew = false;
  try {
    swipe.syncState({ seq: 4, keys: [] }, { seq: 3, keys: ['1'] }, page, null);
  } catch (err) { staleThrew = true; }
  assert(!staleThrew, 'empty cart list clears openRow without touching the last removed node');
}

function stripWxsNoise(src) {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === '/' && n === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 2;
      out += ' ';
      continue;
    }
    if (c === '/' && n === '/') {
      i += 2;
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }
    if (c === '"' || c === "'") {
      const q = c;
      i += 1;
      while (i < src.length) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === q) { i += 1; break; }
        i += 1;
      }
      out += '""';
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

function listWxsFiles(dir, out) {
  fs.readdirSync(dir).forEach((name) => {
    if (name === 'node_modules' || name === '.git') return;
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (st.isDirectory()) listWxsFiles(full, out);
    else if (/\.wxs$/.test(name)) out.push(full);
  });
  return out;
}

function testWxsSyntax() {
  const files = listWxsFiles(root, []);
  assert(files.length >= 2, 'repo still ships the cart and sheet WXS modules');
  files.forEach((file) => {
    const rel = path.relative(root, file);
    const code = stripWxsNoise(fs.readFileSync(file, 'utf8'));
    assert(!/\btry\b/.test(code), rel + ' does not use try');
    assert(!/\bcatch\b/.test(code), rel + ' does not use catch');
    assert(!/\bthrow\b/.test(code), rel + ' does not use throw');
    assert(!/\blet\b/.test(code), rel + ' does not use let');
    assert(!/\bconst\b/.test(code), rel + ' does not use const');
    assert(!/=>/.test(code), rel + ' does not use arrow functions');
    assert(code.indexOf('`') < 0, rel + ' does not use template literals');
  });
}

async function main() {
  const seed = require('../data/seed');
  validateSeed(seed);
  testWxsSyntax();
  testStore(seed);
  testStorageMigration(seed);
  testIndexes(seed);
  testSearch(seed);
  testSearchPagination(seed);
  testStatsHelpers();
  testLocalFeatures(seed);
  await testCloudFeatures(seed);
  testPerf(seed);
  await testLikes();
  await testCloudFunction();
  await testFeedbackCloud();
  testMiniProgramSources();
  testPhaseComponents();
  testTweenHelper();
  testLazySearchAndWindow(seed);
  testLayoutHelpers();
  testWideScreenStyles();
  testHighlightAndRecent();
  testStoreRegressions(seed);
  await testPageRegressions(seed);
  testSwipeRows();
  await testSecondReview(seed);
  testUiDetails(seed);
  testFinalReview(seed);
  await testAuditFixes(seed);
  await testPostAuditFixes(seed);

  console.log('passed:', passed);
  console.log('failed:', failed);
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
