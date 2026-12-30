/**
 * 本地数据层：对应 Android 端 SqliteMenuRepository + OfflineSyncStore 的职责。
 * 数据结构与云端快照（schemaVersion 1）字段一一对应，可与 Android 端共用账号数据。
 * 金额一律为整数「分」。
 *
 * 存储策略：内置菜单（seed.shops / seed.dishes）只读驻留内存；
 * 本地只持久化用户增量（自定义店铺/菜品、清单、订单、图片覆盖）。官方菜单条目不能在本机删除。
 * 旧版把整份菜单写入 hc_data 的数据会在首次加载时无感迁移。
 */
const IMAGES_KEY = 'hc_images';
const DATA_KEY = 'hc_data';
const EATLOG_KEY = 'hc_eatlog';
const REMOTE_KEY = 'hc_remote_menu';
const STORAGE_FORMAT = 2;
/* 本机新增的店铺/菜品从这个号段起编号，避免和以后发布的官方 id 撞上 */
const CUSTOM_ID_BASE = 1000000;
const seed = require('../data/seed');
const prefsUtil = require('./prefs');
const menuSchema = require('./menuSchema');

let cache = null;
let index = null;
let revision = 0;
let eatLogRevision = 0;
let imagesCache = null;
let remoteCache;

const DEFAULT_HALLS = [
  { id: 1, name: '荷园', sort: 0, floors: [1, 2, 3] },
  { id: 2, name: '芷园', sort: 1, floors: [1, 2, 3], closedFloors: [3] },
  { id: 3, name: '莘园', sort: 2, floors: [1, 2] },
  { id: 4, name: '西园', sort: 3, floors: [1, 2, 3] },
  { id: 5, name: '稻香园', sort: 4, floors: [1] },
  { id: 6, name: '绿榕园', sort: 5, floors: [2, 3] }
];

/** 旧数据迁移用：按食堂名补楼层配置。 */
const HALL_FLOORS = {};
DEFAULT_HALLS.forEach((h) => { HALL_FLOORS[h.name] = h.floors; });
const HALL_CLOSED = {};
DEFAULT_HALLS.forEach((h) => { HALL_CLOSED[h.name] = h.closedFloors || []; });

function hallFloors(name) {
  const f = HALL_FLOORS[name];
  return Array.isArray(f) ? f.slice() : [1];
}

function hallClosedFloors(name) {
  const f = HALL_CLOSED[name];
  return Array.isArray(f) ? f.slice() : [];
}

/** 给没有 floors 字段的旧食堂数据补上楼层配置。返回是否改过数据。 */
function ensureFloors(d) {
  let changed = false;
  (d.halls || []).forEach((h) => {
    if (!Array.isArray(h.floors)) {
      h.floors = hallFloors(h.name);
      changed = true;
    }
    if (!Array.isArray(h.closedFloors)) {
      h.closedFloors = hallClosedFloors(h.name);
      changed = true;
    }
  });
  return changed;
}

function sortSizes(sizes) {
  if (!Array.isArray(sizes) || !sizes.length) return null;
  return sizes.slice().sort((a, b) => (a.price || 0) - (b.price || 0));
}

function seedIdSet(list) {
  const ids = {};
  (list || []).forEach((x) => { ids[x.id] = true; });
  return ids;
}

function cloneToppings(toppings) {
  return Array.isArray(toppings) ? toppings : null;
}

function toppingSum(shop, note) {
  const noteStr = note || '';
  return shop && Array.isArray(shop.toppings)
    ? shop.toppings.reduce((s, t) => s + (noteStr.indexOf('加' + t.name) >= 0 ? (t.price || 0) : 0), 0)
    : 0;
}

function linePrice(dish, shop, sizeName, note) {
  const size = sizeName || '';
  const sizeObj = dish && Array.isArray(dish.sizes) ? dish.sizes.find((s) => s.name === size) : null;
  const basePrice = sizeObj ? sizeObj.price : (dish ? dish.price : 0);
  return (basePrice || 0) + toppingSum(shop, note);
}

function emptyUserState() {
  return {
    format: STORAGE_FORMAT,
    seedVersion: seed.version,
    cart: [],
    orders: [],
    customShops: [],
    customDishes: [],
    imageIds: { shops: {}, dishes: {} },
    prefs: prefsUtil.defaultPrefs()
  };
}

function asImageMap(v) {
  return v && typeof v === 'object' ? v : {};
}

/** 把数据包内容套用到一份数据上：菜单以数据包为准，想吃清单保留仍存在的菜品。
 * 本机新增的店铺/菜品（custom，或旧数据里 id 不在新数据包中的项）会合并回去。
 */
function applySeedData(d) {
  const menu = activeMenu();
  const halls = (Array.isArray(menu.halls) && menu.halls.length) ? menu.halls : DEFAULT_HALLS;
  const shops = Array.isArray(menu.shops) ? menu.shops : [];
  const dishes = Array.isArray(menu.dishes) ? menu.dishes : [];
  const prevShops = Array.isArray(d.shops) ? d.shops : [];
  const prevDishes = Array.isArray(d.dishes) ? d.dishes : [];
  const seedShopIds = seedIdSet(shops);
  const seedDishIds = seedIdSet(dishes);

  d.halls = halls.map((h, i) => ({
    id: h.id, name: h.name, sort: typeof h.sort === 'number' ? h.sort : i,
    floors: Array.isArray(h.floors) ? h.floors : hallFloors(h.name),
    closedFloors: Array.isArray(h.closedFloors) ? h.closedFloors : hallClosedFloors(h.name)
  }));
  d.shops = shops.map((s) => ({
    id: s.id, hallId: s.hallId, name: s.name,
    description: s.description || '', imageId: s.imageId || null,
    notice: s.notice || '',
    toppings: cloneToppings(s.toppings),
    floor: typeof s.floor === 'number' && s.floor > 0 ? s.floor : 1
  }));
  d.dishes = dishes.map((x) => ({
    id: x.id, shopId: x.shopId, name: x.name,
    category: x.category || '推荐', description: x.description || '',
    price: x.price,
    sizes: sortSizes(x.sizes),
    imageId: x.imageId || null
  }));

  const shopById = {};
  d.shops.forEach((s) => { shopById[s.id] = s; });
  prevShops.forEach((s) => {
    if (!s || shopById[s.id]) return;
    if (!(s.custom || !seedShopIds[s.id])) return;
    const kept = {
      id: s.id, hallId: s.hallId, name: s.name,
      description: s.description || '', imageId: s.imageId || null,
      notice: s.notice || '',
      toppings: cloneToppings(s.toppings),
      floor: typeof s.floor === 'number' && s.floor > 0 ? s.floor : 1,
      custom: true
    };
    d.shops.push(kept);
    shopById[kept.id] = kept;
  });

  const dishById = {};
  d.dishes.forEach((x) => { dishById[x.id] = x; });
  prevDishes.forEach((x) => {
    if (!x || dishById[x.id]) return;
    if (!(x.custom || !seedDishIds[x.id])) return;
    if (!shopById[x.shopId]) return;
    const kept = {
      id: x.id, shopId: x.shopId, name: x.name,
      category: x.category || '推荐', description: x.description || '',
      price: x.price,
      sizes: sortSizes(x.sizes),
      imageId: x.imageId || null,
      custom: true
    };
    d.dishes.push(kept);
    dishById[kept.id] = kept;
  });

  d.seedVersion = menu.version;
  if (!Array.isArray(d.cart)) d.cart = [];
  if (!Array.isArray(d.orders)) d.orders = [];
  refreshCartSnapshots(d);
  return d;
}

function readRemoteMenu() {
  if (remoteCache !== undefined) return remoteCache;
  try {
    const raw = wx.getStorageSync(REMOTE_KEY);
    remoteCache = raw && menuSchema.validateMenu(raw).ok ? raw : null;
  } catch (e) {
    remoteCache = null;
  }
  return remoteCache;
}

function activeMenu() {
  /* readRemoteMenu 已校验过缓存菜单，这里不再对整份 300KB+ 数据包重复 validateMenu */
  return menuSchema.pickActiveMenu(seed, readRemoteMenu(), true).menu;
}

function menuInfo() {
  const picked = menuSchema.pickActiveMenu(seed, readRemoteMenu(), true);
  return {
    version: picked.version,
    source: picked.source,
    bundledVersion: seed.version || 0
  };
}

function seedHasMenu() {
  const menu = activeMenu();
  return (Array.isArray(menu.shops) && menu.shops.length) ||
    (Array.isArray(menu.dishes) && menu.dishes.length);
}

function fallbackMenu() {
  return {
    halls: DEFAULT_HALLS.map((h) => ({ id: h.id, name: h.name, sort: h.sort, floors: h.floors.slice(), closedFloors: (h.closedFloors || []).slice() })),
    shops: [{ id: 1, hallId: 1, name: '荷园示例小炒', description: '示例店铺，可在本机继续添加', imageId: null, floor: 1 }],
    dishes: [{
      id: 1, shopId: 1, name: '招牌鸡腿饭', category: '推荐',
      description: '菜单示例，名称和价格均可扩展编辑', price: 1800, imageId: null
    }],
    seedVersion: activeMenu().version,
    cart: [],
    orders: []
  };
}

function applyImageIds(d, imageIds) {
  const shops = asImageMap(imageIds && imageIds.shops);
  const dishes = asImageMap(imageIds && imageIds.dishes);
  d.shops.forEach((s) => {
    if (shops[s.id]) s.imageId = shops[s.id];
  });
  d.dishes.forEach((x) => {
    if (dishes[x.id]) x.imageId = dishes[x.id];
  });
}

function assembleFromUser(user) {
  const state = user || emptyUserState();
  let d;
  if (seedHasMenu()) {
    d = applySeedData({
      shops: Array.isArray(state.customShops) ? state.customShops : [],
      dishes: Array.isArray(state.customDishes) ? state.customDishes : [],
      cart: Array.isArray(state.cart) ? state.cart : [],
      orders: Array.isArray(state.orders) ? state.orders : []
    });
  } else {
    d = fallbackMenu();
    d.cart = Array.isArray(state.cart) ? state.cart : [];
    d.orders = Array.isArray(state.orders) ? state.orders : [];
  }
  applyImageIds(d, state.imageIds);
  ensureFloors(d);
  refreshCartSnapshots(d);
  d.prefs = prefsUtil.normalizePrefs(state.prefs);
  return d;
}

/**
 * 整包存储时期发布过的菜单里最大的 [店铺 id, 菜品 id]。
 * 那时本机新增的条目没有 custom 标记，但编号一定大于当时的最大值，据此认出来。
 */
const LEGACY_MAX_IDS = { 130: [184, 3205], 142: [188, 3425], 148: [193, 3486], 149: [193, 3486] };

function legacyCustomTest(seedVersion, slot, officialIds) {
  const max = LEGACY_MAX_IDS[seedVersion];
  return (x) => !!x.custom || (max ? x.id > max[slot] : !officialIds[x.id]);
}

function sameItem(official, custom, kind) {
  if (official.name !== custom.name) return false;
  return kind === 'shops'
    ? official.hallId === custom.hallId && (official.floor || 1) === (custom.floor || 1)
    : official.shopId === custom.shopId && official.price === custom.price;
}

/** 返回 { 旧 id: 新 id }：官方已收录同一条目时并入官方 id，仅仅编号相撞时换到自定义号段。 */
function planCustomIds(customs, officials, kind) {
  const officialById = {};
  const officialByName = {};
  officials.forEach((o) => {
    officialById[o.id] = o;
    (officialByName[o.name] = officialByName[o.name] || []).push(o);
  });
  let next = nextCustomId(customs);
  const map = {};
  customs.forEach((c) => {
    const twin = (officialByName[c.name] || []).find((o) => sameItem(o, c, kind));
    if (twin) map[c.id] = twin.id;
    else if (officialById[c.id]) { map[c.id] = next; next += 1; }
  });
  return map;
}

/** 并入官方 id 后可能出现同键的两行：状态相同则合并数量，否则留下未吃的那行。 */
function mergeCartLines(lines) {
  const byKey = {};
  const out = [];
  lines.forEach((l) => {
    const key = l.dishId + ':' + (l.note || '') + ':' + (l.size || '');
    const at = byKey[key];
    if (at === undefined) {
      byKey[key] = out.length;
      out.push(l);
    } else if (!!out[at].done === !!l.done) {
      out[at] = Object.assign({}, out[at], { quantity: out[at].quantity + l.quantity });
    } else if (!l.done) {
      out[at] = l;
    }
  });
  return out;
}

function remapKeys(obj, map) {
  const out = {};
  Object.keys(obj || {}).forEach((k) => { out[map[k] !== undefined ? map[k] : k] = obj[k]; });
  return out;
}

/**
 * 菜单升级后，本机新增条目的 id 可能被官方新条目占用。
 * 把清单、收藏、备注、图片和饮食记录一起改到新 id，用户的数据不丢也不会指到别的菜。
 * 返回是否改动过。
 */
function resolveIdConflicts(user) {
  if (!user.customShops.length && !user.customDishes.length) return false;
  const menu = activeMenu();
  const shopMap = planCustomIds(user.customShops, menu.shops || [], 'shops');
  const toShop = (id) => (shopMap[id] !== undefined ? shopMap[id] : id);
  user.customDishes = user.customDishes.map((x) => Object.assign({}, x, { shopId: toShop(x.shopId) }));
  const dishMap = planCustomIds(user.customDishes, menu.dishes || [], 'dishes');
  const toDish = (id) => (dishMap[id] !== undefined ? dishMap[id] : id);
  if (!Object.keys(shopMap).length && !Object.keys(dishMap).length) return false;

  const officialShops = seedIdSet(menu.shops);
  const officialDishes = seedIdSet(menu.dishes);
  user.customShops = user.customShops
    .map((s) => Object.assign({}, s, { id: toShop(s.id) })).filter((s) => !officialShops[s.id]);
  user.customDishes = user.customDishes
    .map((x) => Object.assign({}, x, { id: toDish(x.id) })).filter((x) => !officialDishes[x.id]);
  user.cart = mergeCartLines(user.cart.map((l) => Object.assign({}, l, { dishId: toDish(l.dishId), shopId: toShop(l.shopId) })));
  user.imageIds = { shops: remapKeys(user.imageIds.shops, shopMap), dishes: remapKeys(user.imageIds.dishes, dishMap) };
  const p = user.prefs;
  p.favShops = p.favShops.map(toShop);
  p.banShops = p.banShops.map(toShop);
  p.favDishes = p.favDishes.map(toDish);
  p.banDishes = p.banDishes.map(toDish);
  p.notes = { shops: remapKeys(p.notes.shops, shopMap), dishes: remapKeys(p.notes.dishes, dishMap) };

  const pathMap = {};
  Object.keys(shopMap).forEach((id) => { pathMap['shops/' + id] = 'shops/' + shopMap[id]; });
  Object.keys(dishMap).forEach((id) => { pathMap['dishes/' + id] = 'dishes/' + dishMap[id]; });
  const localImages = imagesMap();
  if (Object.keys(localImages).some((k) => pathMap[k])) saveImagesMap(remapKeys(localImages, pathMap));
  const logs = loadEatLogs();
  if (logs.some((l) => dishMap[l.dishId] !== undefined)) {
    persistEatLogs(logs.map((l) => Object.assign({}, l, { dishId: toDish(l.dishId) })));
  }
  return true;
}

function isCompactFormat(raw) {
  return !!(raw && raw.format === STORAGE_FORMAT);
}

function isLegacyMenu(raw) {
  return !!(raw && (Array.isArray(raw.shops) || Array.isArray(raw.dishes) || (Array.isArray(raw.halls) && raw.halls.length)));
}

/** 从旧版整包菜单或残缺存储提取用户增量。 */
function migrateRaw(raw) {
  if (!raw || typeof raw !== 'object') return { user: emptyUserState(), migrated: true };
  if (isCompactFormat(raw)) {
    const user = emptyUserState();
    user.seedVersion = raw.seedVersion || activeMenu().version;
    user.cart = Array.isArray(raw.cart) ? raw.cart : [];
    user.orders = Array.isArray(raw.orders) ? raw.orders : [];
    user.customShops = Array.isArray(raw.customShops) ? raw.customShops : [];
    user.customDishes = Array.isArray(raw.customDishes) ? raw.customDishes : [];
    user.imageIds = {
      shops: asImageMap(raw.imageIds && raw.imageIds.shops),
      dishes: asImageMap(raw.imageIds && raw.imageIds.dishes)
    };
    user.prefs = prefsUtil.normalizePrefs(raw.prefs);
    const dirty = raw.seedVersion !== activeMenu().version ||
      !Array.isArray(raw.cart) || !Array.isArray(raw.orders) ||
      !Array.isArray(raw.customShops) || !Array.isArray(raw.customDishes) ||
      !raw.prefs;
    return { user, migrated: dirty };
  }

  const user = emptyUserState();
  user.seedVersion = raw.seedVersion || 0;
  user.cart = Array.isArray(raw.cart) ? raw.cart : [];
  user.orders = Array.isArray(raw.orders) ? raw.orders : [];
  user.prefs = prefsUtil.normalizePrefs(raw.prefs);

  const menu = activeMenu();
  const isMyShop = legacyCustomTest(raw.seedVersion, 0, seedIdSet(menu.shops));
  const isMyDish = legacyCustomTest(raw.seedVersion, 1, seedIdSet(menu.dishes));

  (Array.isArray(raw.shops) ? raw.shops : []).forEach((s) => {
    if (!s) return;
    if (s.imageId) user.imageIds.shops[s.id] = s.imageId;
    if (isMyShop(s)) {
      user.customShops.push({
        id: s.id, hallId: s.hallId, name: s.name,
        description: s.description || '', imageId: s.imageId || null,
        notice: s.notice || '',
        toppings: cloneToppings(s.toppings),
        floor: typeof s.floor === 'number' && s.floor > 0 ? s.floor : 1,
        custom: true
      });
    }
  });
  (Array.isArray(raw.dishes) ? raw.dishes : []).forEach((x) => {
    if (!x) return;
    if (x.imageId) user.imageIds.dishes[x.id] = x.imageId;
    if (isMyDish(x)) {
      user.customDishes.push({
        id: x.id, shopId: x.shopId, name: x.name,
        category: x.category || '推荐', description: x.description || '',
        price: x.price,
        sizes: sortSizes(x.sizes),
        imageId: x.imageId || null,
        custom: true
      });
    }
  });

  return { user, migrated: true };
}

function extractUserState(d) {
  const user = emptyUserState();
  const menu = activeMenu();
  user.seedVersion = d.seedVersion || menu.version;
  user.cart = Array.isArray(d.cart) ? d.cart : [];
  user.orders = Array.isArray(d.orders) ? d.orders : [];
  const seedShopIds = seedIdSet(menu.shops);
  const seedDishIds = seedIdSet(menu.dishes);
  (d.shops || []).forEach((s) => {
    if (s.imageId) user.imageIds.shops[s.id] = s.imageId;
    if (s.custom || !seedShopIds[s.id]) {
      user.customShops.push({
        id: s.id, hallId: s.hallId, name: s.name,
        description: s.description || '', imageId: s.imageId || null,
        notice: s.notice || '',
        toppings: cloneToppings(s.toppings),
        floor: typeof s.floor === 'number' && s.floor > 0 ? s.floor : 1,
        custom: true
      });
    }
  });
  (d.dishes || []).forEach((x) => {
    if (x.imageId) user.imageIds.dishes[x.id] = x.imageId;
    if (x.custom || !seedDishIds[x.id]) {
      user.customDishes.push({
        id: x.id, shopId: x.shopId, name: x.name,
        category: x.category || '推荐', description: x.description || '',
        price: x.price,
        sizes: sortSizes(x.sizes),
        imageId: x.imageId || null,
        custom: true
      });
    }
  });
  user.prefs = prefsUtil.normalizePrefs(d.prefs);
  return user;
}

function buildIndex(d) {
  const hallById = {};
  const shopById = {};
  const dishById = {};
  const dishesByShopId = {};
  const dishCountByShop = {};
  const shopsByHallId = {};
  (d.halls || []).forEach((h) => { hallById[h.id] = h; });
  (d.shops || []).forEach((s) => {
    shopById[s.id] = s;
    if (!shopsByHallId[s.hallId]) shopsByHallId[s.hallId] = [];
    shopsByHallId[s.hallId].push(s);
  });
  (d.dishes || []).forEach((x) => {
    dishById[x.id] = x;
    if (!dishesByShopId[x.shopId]) dishesByShopId[x.shopId] = [];
    dishesByShopId[x.shopId].push(x);
    dishCountByShop[x.shopId] = (dishCountByShop[x.shopId] || 0) + 1;
  });
  return {
    hallById,
    shopById,
    dishById,
    dishesByShopId,
    dishCountByShop,
    shopsByHallId,
    searchRows: null
  };
}

function buildSearchRows(d, idx) {
  const shopById = (idx && idx.shopById) || {};
  const searchRows = [];
  (d.dishes || []).forEach((x) => {
    const shop = shopById[x.shopId];
    searchRows.push({
      dish: x,
      nameLower: String(x.name || '').toLowerCase(),
      shopId: x.shopId,
      hallId: shop ? shop.hallId : 0
    });
  });
  return searchRows;
}

function rebuildIndex(d) {
  index = buildIndex(d);
  return index;
}

function bumpRevision() {
  revision += 1;
}

/** 把清单行的菜名、店名、价格同步到当前菜单。规格失效时回退到菜品基础价。 */
function refreshCartSnapshots(d) {
  const dishById = {};
  (d.dishes || []).forEach((x) => { dishById[x.id] = x; });
  const shopById = {};
  (d.shops || []).forEach((s) => { shopById[s.id] = s; });
  let changed = false;
  d.cart = (d.cart || []).filter((l) => dishById[l.dishId]).map((l) => {
    const dish = dishById[l.dishId];
    const shop = shopById[dish.shopId];
    let size = l.size || '';
    if (size && !(Array.isArray(dish.sizes) && dish.sizes.some((s) => s.name === size))) size = '';
    const next = {
      dishId: l.dishId,
      shopId: dish.shopId,
      shopName: shop ? shop.name : (l.shopName || ''),
      dishName: dish.name,
      price: linePrice(dish, shop, size, l.note),
      quantity: l.quantity,
      note: l.note || '',
      size
    };
    if (l.done) next.done = true;
    if (l.eatLogId) next.eatLogId = l.eatLogId;
    if (next.shopName !== l.shopName || next.dishName !== l.dishName || next.price !== l.price ||
        next.shopId !== l.shopId || (next.size || '') !== (l.size || '')) {
      changed = true;
    }
    return next;
  });
  return changed;
}

function init() {
  if (!wx.getStorageSync(DATA_KEY)) {
    wx.setStorageSync(DATA_KEY, emptyUserState());
  }
}

function load() {
  if (cache) return cache;
  const raw = wx.getStorageSync(DATA_KEY);
  const migrated = migrateRaw(raw);
  const remapped = resolveIdConflicts(migrated.user);
  const d = assembleFromUser(migrated.user);
  if (remapped || migrated.migrated || !isCompactFormat(raw) || (raw && raw.seedVersion !== activeMenu().version)) {
    save(d);
  } else {
    cache = d;
    rebuildIndex(d);
  }
  return d;
}

function persistUser(d) {
  cache = d;
  bumpRevision();
  try {
    wx.setStorageSync(DATA_KEY, extractUserState(d));
  } catch (e) { /* 存储失败时仍保留内存数据，避免页面直接崩溃 */ }
}

/** 清单、偏好、订单等用户态写入：菜单没变，保留已建好的店铺/菜品索引和搜索行。 */
function saveUser(d) {
  persistUser(d);
}

function save(d) {
  rebuildIndex(d);
  persistUser(d);
}

function resetCache() {
  cache = null;
  index = null;
  imagesCache = null;
  remoteCache = undefined;
}

function applyRemoteMenu(payload) {
  const checked = menuSchema.validateMenu(payload);
  if (!checked.ok) return { ok: false, error: checked.error };
  if ((payload.version || 0) <= (seed.version || 0)) {
    return { ok: true, applied: false, reason: 'bundled' };
  }
  try {
    wx.setStorageSync(REMOTE_KEY, payload);
  } catch (e) {
    return { ok: false, error: '云端菜单写入失败' };
  }
  remoteCache = payload;
  const raw = wx.getStorageSync(DATA_KEY);
  const user = migrateRaw(raw).user;
  resolveIdConflicts(user);
  const d = assembleFromUser(user);
  save(d);
  return { ok: true, applied: true, version: payload.version, source: 'remote' };
}

function peek() {
  return cache;
}

function getRevision() {
  return revision;
}

function getEatLogRevision() {
  return eatLogRevision;
}

function getIndex() {
  load();
  return index || rebuildIndex(cache);
}

/** 首次搜索或空闲预热时才构建小写菜名索引，冷启动只保留轻量结构。 */
function ensureSearchIndex() {
  const idx = getIndex();
  if (idx.searchRows) return idx;
  idx.searchRows = buildSearchRows(cache || {}, idx);
  return idx;
}

function searchIndexReady() {
  return !!(index && index.searchRows);
}

function shopById(id) {
  return getIndex().shopById[id] || null;
}

function dishById(id) {
  return getIndex().dishById[id] || null;
}

function dishesOfShop(shopId) {
  return getIndex().dishesByShopId[shopId] || [];
}

function dishCountOfShop(shopId) {
  return getIndex().dishCountByShop[shopId] || 0;
}

function shopsOfHall(hallId) {
  return getIndex().shopsByHallId[hallId] || [];
}

function hallById(id) {
  return getIndex().hallById[id] || null;
}

function nextId(list) {
  let max = 0;
  list.forEach((x) => { if (x.id > max) max = x.id; });
  return max + 1;
}

function nextCustomId(list) {
  return Math.max(CUSTOM_ID_BASE, nextId(list));
}

/* ---------------- 本地图片 ---------------- */

function imagesMap() {
  if (imagesCache) return imagesCache;
  imagesCache = wx.getStorageSync(IMAGES_KEY) || {};
  return imagesCache;
}

function saveImagesMap(m) {
  imagesCache = m;
  wx.setStorageSync(IMAGES_KEY, m);
}

function localImage(entity, id) {
  return imagesMap()[entity + '/' + id] || '';
}

function setLocalImage(entity, id, path) {
  const m = imagesMap();
  m[entity + '/' + id] = path;
  saveImagesMap(m);
}

/** 把临时图片复制到用户目录，避免临时文件被回收。 */
function persistTempImage(tempPath) {
  if (!tempPath) return '';
  const fs = wx.getFileSystemManager();
  const dir = wx.env.USER_DATA_PATH + '/menu-images';
  try { fs.mkdirSync(dir, true); } catch (e) { /* 已存在 */ }
  const target = dir + '/local-' + Date.now() + '-' + Math.floor(Math.random() * 1000);
  try {
    fs.copyFileSync(tempPath, target);
    return target;
  } catch (e) {
    return tempPath;
  }
}

/* ---------------- 店铺与菜品 ---------------- */

function addShop(hallId, name, description, floor) {
  const d = load();
  const id = nextCustomId(d.shops);
  d.shops.push({
    id, hallId, name, description: description || '', imageId: null,
    notice: '', toppings: null,
    floor: typeof floor === 'number' && floor > 0 ? floor : 1,
    custom: true
  });
  save(d);
  return id;
}

/** 清掉已删除条目的图片、收藏和备注，避免以后新增的条目沿用同一编号时把它们捡回来。 */
function forgetItems(d, kind, ids) {
  const gone = {};
  ids.forEach((id) => { gone[id] = true; });
  const m = imagesMap();
  const keys = Object.keys(m).filter((k) => k.indexOf(kind + '/') === 0 && gone[k.slice(kind.length + 1)]);
  if (keys.length) {
    keys.forEach((k) => {
      try { wx.getFileSystemManager().unlinkSync(m[k]); } catch (e) { /* 文件已不在 */ }
      delete m[k];
    });
    saveImagesMap(m);
  }
  const p = prefsUtil.normalizePrefs(d.prefs);
  const suffix = kind === 'shops' ? 'Shops' : 'Dishes';
  p['fav' + suffix] = p['fav' + suffix].filter((id) => !gone[id]);
  p['ban' + suffix] = p['ban' + suffix].filter((id) => !gone[id]);
  ids.forEach((id) => { delete p.notes[kind][id]; });
  d.prefs = p;
}

/** 只能删除本机新增的菜品；官方菜单条目返回 false。 */
function deleteDish(dishId) {
  const d = load();
  const dish = dishById(dishId);
  if (!dish || !dish.custom) return false;
  d.dishes = d.dishes.filter((x) => x.id !== dishId);
  d.cart = d.cart.filter((l) => l.dishId !== dishId);
  forgetItems(d, 'dishes', [dishId]);
  save(d);
  return true;
}

/** 只能删除本机新增的店铺；官方菜单条目返回 false。 */
function deleteShop(shopId) {
  const d = load();
  const shop = shopById(shopId);
  if (!shop || !shop.custom) return false;
  forgetItems(d, 'dishes', d.dishes.filter((x) => x.shopId === shopId).map((x) => x.id));
  forgetItems(d, 'shops', [shopId]);
  d.shops = d.shops.filter((s) => s.id !== shopId);
  d.dishes = d.dishes.filter((x) => x.shopId !== shopId);
  d.cart = d.cart.filter((l) => l.shopId !== shopId);
  save(d);
  return true;
}

function addDish(shopId, name, category, description, priceCents) {
  const d = load();
  const id = nextCustomId(d.dishes);
  d.dishes.push({
    id, shopId, name, category: category || '推荐',
    description: description || '', price: priceCents, imageId: null,
    custom: true
  });
  save(d);
  return id;
}

/* ---------------- 购物车 ---------------- */

/** 对应 Android 的 cart_key = "${dishId}:${note}"，带规格时为 "${dishId}:${note}:${size}"。 */
function changeCartQuantity(dishId, note, delta, sizeName) {
  const d = load();
  const size = sizeName || '';
  const key = dishId + ':' + (note || '') + ':' + size;
  const idx = d.cart.findIndex((l) => (l.dishId + ':' + (l.note || '') + ':' + (l.size || '')) === key);
  const quantity = (idx >= 0 ? d.cart[idx].quantity : 0) + delta;
  if (quantity <= 0) {
    if (idx >= 0) d.cart.splice(idx, 1);
    saveUser(d);
    return;
  }
  const dish = dishById(dishId);
  const prev = idx >= 0 ? d.cart[idx] : null;
  const shop = dish ? shopById(dish.shopId) : null;
  /* 小料（奶茶式加料）：note 里「加XX」按店铺 toppings 定价累加 */
  const price = dish ? linePrice(dish, shop, size, note) : (prev ? prev.price : 0);
  const line = {
    dishId,
    shopId: dish ? dish.shopId : (prev ? prev.shopId : 0),
    shopName: shop ? shop.name : (prev ? prev.shopName : ''),
    dishName: dish ? dish.name : (prev ? prev.dishName : ''),
    price,
    quantity,
    note: note || '',
    size
  };
  // 更新已有行时保留「已吃」勾选状态，避免重新勾选造成统计重复
  if (prev && prev.done) line.done = true;
  if (prev && prev.eatLogId) line.eatLogId = prev.eatLogId;
  d.cart[idx >= 0 ? idx : d.cart.length] = line;
  if (prev && prev.done) {
    /* 已勾选状态下数量变化：同步更新这一行自己的记录；旧数据没有记录 id 时才按同菜匹配 */
    const logs = loadEatLogs();
    const log = prev.eatLogId
      ? logs.find((x) => x.id === prev.eatLogId)
      : logs.slice().reverse().find((x) => x.dishId === dishId && (x.note || '') === (note || '') && (x.size || '') === size && !x.rating);
    if (log) {
      log.priceCents = price * quantity;
      persistEatLogs(logs);
    }
  }
  saveUser(d);
}

/**
 * 从菜单存入清单。同一道菜上次已经打勾时，这次是新的一餐：
 * 换成一条未吃的新行，之前的饮食记录原样保留。
 */
function addToCart(dishId, note, quantity, sizeName) {
  const d = load();
  const i = d.cart.findIndex((l) => l.dishId === dishId && (l.note || '') === (note || '') && (l.size || '') === (sizeName || ''));
  if (i >= 0 && d.cart[i].done) d.cart.splice(i, 1);
  changeCartQuantity(dishId, note, quantity, sizeName);
}

function cartCountOfDish(dishId) {
  return load().cart.reduce((sum, l) => sum + (l.dishId === dishId ? l.quantity : 0), 0);
}

function cartTotal() {
  const d = load();
  return d.cart.reduce((sum, l) => sum + l.price * l.quantity, 0);
}

/** 想吃清单：标记/取消「已吃过」。 */
function toggleCartDone(dishId, note, sizeName) {
  const d = load();
  const size = sizeName || '';
  const key = dishId + ':' + (note || '') + ':' + size;
  const line = d.cart.find((l) => (l.dishId + ':' + (l.note || '') + ':' + (l.size || '')) === key);
  if (line) {
    line.done = !line.done;
    if (line.done) {
      line.eatLogId = addEatLog(line);
    } else {
      // 取消打勾：按清单行记下的记录 id 精确删除；旧数据没有 id 时回退到同菜匹配
      const logs = loadEatLogs();
      let removed = false;
      if (line.eatLogId) {
        const i = logs.findIndex((x) => x.id === line.eatLogId);
        if (i >= 0) {
          logs.splice(i, 1);
          removed = true;
        }
      }
      /* 旧数据没有记录 id 时才按同菜匹配；已有 id 但记录已被统计页删掉时，不能误删更早的同菜记录 */
      if (!removed && !line.eatLogId) {
        for (let i = logs.length - 1; i >= 0; i--) {
          const x = logs[i];
          if (x.dishId === dishId && (x.note || '') === (note || '') && (x.size || '') === size) {
            logs.splice(i, 1);
            break;
          }
        }
      }
      delete line.eatLogId;
      persistEatLogs(logs);
    }
    saveUser(d);
  }
}

/* ---------------- 饮食记录（统计） ---------------- */

function persistEatLogs(logs) {
  eatLogRevision += 1;
  wx.setStorageSync(EATLOG_KEY, logs);
}

function loadEatLogs() {
  const v = wx.getStorageSync(EATLOG_KEY);
  return Array.isArray(v) ? v : [];
}

function addEatLog(line) {
  const shop = shopById(line.shopId);
  const hall = shop ? hallById(shop.hallId) : null;
  const now = new Date();
  const pad = (n) => (n < 10 ? '0' + n : '' + n);
  const logs = loadEatLogs();
  const id = Date.now() * 1000 + (logs.length % 1000);
  logs.push({
    id,
    date: now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()),
    ts: Date.now(),
    dishId: line.dishId,
    name: (line.dishName || '') + (line.size ? '（' + line.size + '）' : ''),
    note: line.note || '',
    size: line.size || '',
    shopName: line.shopName || '',
    hallName: hall ? hall.name : '',
    priceCents: (line.price || 0) * (line.quantity || 1),
    rating: 0
  });
  persistEatLogs(logs);
  return id;
}

function rateEatLog(id, rating) {
  const logs = loadEatLogs();
  const x = logs.find((l) => l.id === id);
  if (x) {
    x.rating = x.rating === rating ? 0 : rating;
    persistEatLogs(logs);
  }
}

function deleteEatLog(id) {
  const logs = loadEatLogs();
  const i = logs.findIndex((l) => l.id === id);
  if (i >= 0) {
    logs.splice(i, 1);
    persistEatLogs(logs);
  }
}

/** 想吃清单：清掉所有已吃过的行。 */
function clearDoneCartLines() {
  const d = load();
  d.cart = d.cart.filter((l) => !l.done);
  saveUser(d);
}

/* ---------------- 订单 ---------------- */

function placeOrder() {
  const d = load();
  if (!d.cart.length) return -1;
  const total = d.cart.reduce((sum, l) => sum + l.price * l.quantity, 0);
  const count = d.cart.reduce((sum, l) => sum + l.quantity, 0);
  const id = nextId(d.orders);
  d.orders.push({
    id,
    createdAt: Date.now(),
    total,
    count,
    lines: d.cart.map((l) => ({
      shopId: l.shopId, shopName: l.shopName, dishId: l.dishId,
      dishName: l.dishName, price: l.price, quantity: l.quantity, note: l.note || ''
    }))
  });
  d.cart = [];
  saveUser(d);
  return id;
}

function loadOrders(startAtTs) {
  const d = load();
  return d.orders
    .filter((o) => (startAtTs == null ? true : o.createdAt >= startAtTs))
    .sort((a, b) => (b.createdAt - a.createdAt) || (b.id - a.id))
    .slice(0, 200);
}

function orderStats(startAtTs) {
  const orders = loadOrders(startAtTs);
  const count = orders.length;
  const total = orders.reduce((s, o) => s + o.total, 0);
  const items = orders.reduce((s, o) => s + o.count, 0);
  const popularMap = {};
  orders.forEach((o) => {
    (o.lines || []).forEach((l) => {
      const k = l.shopName + '|' + l.dishName;
      if (!popularMap[k]) popularMap[k] = { shopName: l.shopName, dishName: l.dishName, quantity: 0 };
      popularMap[k].quantity += l.quantity;
    });
  });
  const popularDishes = Object.keys(popularMap)
    .map((k) => popularMap[k])
    .sort((a, b) => (b.quantity - a.quantity) || a.dishName.localeCompare(b.dishName))
    .slice(0, 5);
  return {
    orderCount: count,
    totalSpentCents: total,
    averageOrderCents: count ? Math.round(total / count) : 0,
    itemCount: items,
    popularDishes
  };
}

/** 导出菜单数据包（不含想吃清单/图片）：主人用它生成 data/seed.js 的内容。 */
function exportSeed() {
  const d = load();
  /* 自定义号段只在本机有效，写进数据包前换成接在官方 id 后面的编号 */
  const renumber = (list) => {
    let next = nextId(list.filter((x) => x.id < CUSTOM_ID_BASE));
    const map = {};
    list.forEach((x) => { map[x.id] = x.id < CUSTOM_ID_BASE ? x.id : next++; });
    return map;
  };
  const shopIds = renumber(d.shops);
  const dishIds = renumber(d.dishes);
  return {
    version: (activeMenu().version || seed.version) + 1,
    halls: d.halls.map((h) => ({
      id: h.id, name: h.name, sort: typeof h.sort === 'number' ? h.sort : 0,
      floors: Array.isArray(h.floors) ? h.floors : hallFloors(h.name),
      closedFloors: Array.isArray(h.closedFloors) ? h.closedFloors : hallClosedFloors(h.name)
    })),
    shops: d.shops.map((s) => ({
      id: shopIds[s.id], hallId: s.hallId, name: s.name,
      description: s.description || '', imageId: null,
      notice: s.notice || '',
      toppings: Array.isArray(s.toppings) ? s.toppings : null,
      floor: typeof s.floor === 'number' && s.floor > 0 ? s.floor : 1
    })),
    dishes: d.dishes.map((x) => ({
      id: dishIds[x.id], shopId: shopIds[x.shopId], name: x.name,
      category: x.category || '推荐', description: x.description || '',
      price: x.price,
      sizes: Array.isArray(x.sizes) ? x.sizes : null,
      imageId: null
    }))
  };
}

/* ---------------- 云端快照 ---------------- */

/** 导出与 Android 端 exportCloudSnapshot() 完全同构的快照对象。 */
function exportCloudSnapshot() {
  const d = load();
  return {
    schemaVersion: 1,
    seedVersion: d.seedVersion || seed.version,
    halls: d.halls.map((h) => ({
      id: h.id, name: h.name, sort: typeof h.sort === 'number' ? h.sort : 0,
      floors: Array.isArray(h.floors) ? h.floors : hallFloors(h.name),
      closedFloors: Array.isArray(h.closedFloors) ? h.closedFloors : hallClosedFloors(h.name)
    })),
    shops: d.shops.map((s) => ({
      id: s.id, hallId: s.hallId, name: s.name,
      description: s.description || '', imageId: s.imageId || null,
      notice: s.notice || '',
      toppings: Array.isArray(s.toppings) ? s.toppings : null,
      floor: typeof s.floor === 'number' && s.floor > 0 ? s.floor : 1,
      custom: !!s.custom
    })),
    dishes: d.dishes.map((x) => ({
      id: x.id, shopId: x.shopId, name: x.name,
      category: x.category || '推荐', description: x.description || '',
      price: x.price, imageId: x.imageId || null,
      sizes: Array.isArray(x.sizes) ? x.sizes : null,
      custom: !!x.custom
    })),
    cart: d.cart.map((l) => ({
      dishId: l.dishId, shopId: l.shopId, shopName: l.shopName,
      dishName: l.dishName, price: l.price, quantity: l.quantity, note: l.note || '',
      size: l.size || '', done: !!l.done, eatLogId: l.eatLogId || null
    })),
    orders: d.orders.map((o) => ({
      id: o.id, createdAt: o.createdAt, total: o.total, count: o.count,
      lines: (o.lines || []).map((l) => ({
        shopId: l.shopId, shopName: l.shopName, dishId: l.dishId,
        dishName: l.dishName, price: l.price, quantity: l.quantity, note: l.note || ''
      }))
    }))
  };
}

function replaceCloudSnapshot(payload) {
  if (!payload || payload.schemaVersion !== 1) throw new Error('云端数据版本不兼容');
  const arr = (v) => (Array.isArray(v) ? v : []);
  const next = {
    seedVersion: payload.seedVersion || seed.version,
    halls: arr(payload.halls).map((h, i) => ({
      id: h.id, name: h.name, sort: typeof h.sort === 'number' ? h.sort : i,
      floors: Array.isArray(h.floors) ? h.floors : hallFloors(h.name),
      closedFloors: Array.isArray(h.closedFloors) ? h.closedFloors : hallClosedFloors(h.name)
    })),
    shops: arr(payload.shops).map((s) => ({
      id: s.id, hallId: s.hallId, name: s.name,
      description: s.description || '', imageId: s.imageId || null,
      notice: s.notice || '',
      toppings: Array.isArray(s.toppings) ? s.toppings : null,
      floor: typeof s.floor === 'number' && s.floor > 0 ? s.floor : 1,
      custom: !!s.custom
    })),
    dishes: arr(payload.dishes).map((x) => ({
      id: x.id, shopId: x.shopId, name: x.name,
      category: x.category || '推荐', description: x.description || '',
      price: x.price, imageId: x.imageId || null,
      sizes: sortSizes(x.sizes),
      custom: !!x.custom
    })),
    cart: arr(payload.cart).map((l) => ({
      dishId: l.dishId, shopId: l.shopId, shopName: l.shopName || '',
      dishName: l.dishName || '', price: l.price, quantity: l.quantity, note: l.note || '',
      size: l.size || '', done: !!l.done, eatLogId: l.eatLogId || null
    })),
    orders: arr(payload.orders).map((o) => ({
      id: o.id, createdAt: o.createdAt, total: o.total, count: o.count,
      lines: arr(o.lines).map((l) => ({
        shopId: l.shopId, shopName: l.shopName || '', dishId: l.dishId,
        dishName: l.dishName || '', price: l.price, quantity: l.quantity, note: l.note || ''
      }))
    }))
  };
  ensureFloors(next);
  save(next);
}

/** 有本地图片但还没上传过云端的实体。 */
function pendingCloudImages() {
  const d = load();
  const out = [];
  d.shops.forEach((s) => {
    const p = localImage('shops', s.id);
    if (p && !s.imageId) out.push({ entity: 'shops', id: s.id, path: p });
  });
  d.dishes.forEach((x) => {
    const p = localImage('dishes', x.id);
    if (p && !x.imageId) out.push({ entity: 'dishes', id: x.id, path: p });
  });
  return out;
}

/** 只有云端 imageId、本地还没有文件的实体。 */
function cloudImagesNeedingDownload() {
  const d = load();
  const out = [];
  d.shops.forEach((s) => {
    if (s.imageId && !localImage('shops', s.id)) out.push({ entity: 'shops', id: s.id, imageId: s.imageId });
  });
  d.dishes.forEach((x) => {
    if (x.imageId && !localImage('dishes', x.id)) out.push({ entity: 'dishes', id: x.id, imageId: x.imageId });
  });
  return out;
}

function setImageId(entity, id, imageId) {
  const d = load();
  const item = entity === 'shops' ? shopById(id) : dishById(id);
  if (item) {
    item.imageId = imageId;
    saveUser(d);
  }
}

/** 退出登录时清空业务数据，仅保留食堂与示例店铺（与 Android resetForLogout 一致）。 */
function getPrefs() {
  const d = load();
  d.prefs = prefsUtil.normalizePrefs(d.prefs);
  return d.prefs;
}

function savePrefs(prefs) {
  const d = load();
  d.prefs = prefsUtil.normalizePrefs(prefs);
  saveUser(d);
  return d.prefs;
}

function resetForLogout() {
  const d = load();
  const fresh = seedHasMenu()
    ? applySeedData({ cart: [], orders: [] })
    : fallbackMenu();
  d.shops = fresh.shops;
  d.dishes = fresh.dishes;
  d.halls = fresh.halls;
  d.cart = [];
  d.orders = [];
  d.prefs = prefsUtil.defaultPrefs();
  d.seedVersion = activeMenu().version;
  save(d);
  saveImagesMap({});
}

module.exports = {
  init, load, resetCache, peek,
  revision: getRevision, eatLogRevision: getEatLogRevision,
  getIndex, buildIndex, ensureSearchIndex, searchIndexReady,
  shopById, dishById, dishesOfShop, dishCountOfShop, shopsOfHall, hallById,
  localImage, setLocalImage, persistTempImage,
  addShop, deleteShop, addDish, deleteDish,
  addToCart, cartCountOfDish, changeCartQuantity, cartTotal, toggleCartDone, clearDoneCartLines,
  placeOrder,
  loadOrders, orderStats,
  loadEatLogs, rateEatLog, deleteEatLog,
  exportSeed,
  exportCloudSnapshot, replaceCloudSnapshot,
  pendingCloudImages, cloudImagesNeedingDownload, setImageId,
  resetForLogout,
  getPrefs, savePrefs,
  menuInfo, applyRemoteMenu,
  DATA_KEY, STORAGE_FORMAT, REMOTE_KEY, CUSTOM_ID_BASE
};
