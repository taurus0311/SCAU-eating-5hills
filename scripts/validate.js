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
const cloudCalls = [];
let cloudHandler = null;

function resetStorage() {
  Object.keys(storage).forEach((k) => { delete storage[k]; });
  storageWrites = 0;
}

global.wx = {
  getStorageSync(key) {
    return Object.prototype.hasOwnProperty.call(storage, key) ? storage[key] : '';
  },
  setStorageSync(key, value) {
    storageWrites += 1;
    storage[key] = JSON.parse(JSON.stringify(value));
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
  });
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
        return {
          async get() {
            const doc = tables[name].find((d) => d._id === id);
            return { data: doc ? Object.assign({}, doc) : null };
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
    'utils/store.js', 'utils/likes.js', 'utils/search.js',
    'pages/search/search.js', 'pages/shop/shop.js', 'pages/halls/halls.js',
    'pages/cart/cart.js', 'pages/profile/profile.js', 'app.js'
  ];
  files.forEach((f) => {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    assert(!/\brequire\(['"]fs['"]\)/.test(src), f + ' has no Node fs');
    assert(!/\bprocess\./.test(src), f + ' has no process API');
  });
  const searchSrc = fs.readFileSync(path.join(root, 'pages/search/search.js'), 'utf8');
  assert(!/results\.length >= 500/.test(searchSrc), 'search page no longer truncates at 500');
  const searchWxml = fs.readFileSync(path.join(root, 'pages/search/search.wxml'), 'utf8');
  assert(/goBack/.test(searchWxml), 'search page has back button');
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  assert(/每人每天一票/.test(readme), 'README describes daily voting');
  assert(!/一人一票/.test(readme), 'README no longer says one vote forever');
}

async function main() {
  const seed = require('../data/seed');
  validateSeed(seed);
  testStore(seed);
  testSearch(seed);
  await testLikes();
  await testCloudFunction();
  testMiniProgramSources();

  console.log('passed:', passed);
  console.log('failed:', failed);
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
