/**
 * 本机偏好：收藏、拉黑、私密备注、随机筛选、餐费预算。
 * 只处理纯数据，不碰菜单数据包。
 */
const NOTE_MAX = 60;
const recentUtil = require('./recent');

function defaultRandom() {
  return {
    budgetCap: 0,
    hallIds: [],
    avoidSpicy: false,
    avoidSoupNoodle: false,
    avoidBlacklist: true,
    excludeRecent: false
  };
}

function defaultBudget() {
  return { monthCents: 0, weekCents: 0 };
}

function defaultPrefs() {
  return {
    favShops: [],
    favDishes: [],
    banShops: [],
    banDishes: [],
    notes: { shops: {}, dishes: {} },
    random: defaultRandom(),
    budget: defaultBudget(),
    recentSearches: []
  };
}

function asIdList(v) {
  const out = [];
  const seen = {};
  (Array.isArray(v) ? v : []).forEach((id) => {
    const n = Number(id);
    if (!n || seen[n]) return;
    seen[n] = true;
    out.push(n);
  });
  return out;
}

function asNoteMap(v) {
  const out = {};
  if (!v || typeof v !== 'object') return out;
  Object.keys(v).forEach((k) => {
    const text = String(v[k] || '').trim().slice(0, NOTE_MAX);
    if (text) out[k] = text;
  });
  return out;
}

function normalizePrefs(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const random = src.random && typeof src.random === 'object' ? src.random : {};
  const budget = src.budget && typeof src.budget === 'object' ? src.budget : {};
  const cap = Number(random.budgetCap) || 0;
  return {
    favShops: asIdList(src.favShops),
    favDishes: asIdList(src.favDishes),
    banShops: asIdList(src.banShops),
    banDishes: asIdList(src.banDishes),
    notes: {
      shops: asNoteMap(src.notes && src.notes.shops),
      dishes: asNoteMap(src.notes && src.notes.dishes)
    },
    random: {
      budgetCap: cap > 0 ? cap : 0,
      hallIds: asIdList(random.hallIds),
      avoidSpicy: !!random.avoidSpicy,
      avoidSoupNoodle: !!random.avoidSoupNoodle,
      avoidBlacklist: random.avoidBlacklist !== false,
      excludeRecent: !!random.excludeRecent
    },
    budget: {
      monthCents: Math.max(0, Math.round(Number(budget.monthCents) || 0)),
      weekCents: Math.max(0, Math.round(Number(budget.weekCents) || 0))
    },
    recentSearches: recentUtil.normalizeRecent(src.recentSearches)
  };
}

function hasId(list, id) {
  return (list || []).indexOf(Number(id)) >= 0;
}

function toggleId(list, id) {
  const n = Number(id);
  const next = (list || []).slice();
  const i = next.indexOf(n);
  if (i >= 0) next.splice(i, 1);
  else next.push(n);
  return next;
}

function markOf(prefs, kind, id) {
  const p = normalizePrefs(prefs);
  if (kind === 'shops') {
    if (hasId(p.banShops, id)) return 'ban';
    if (hasId(p.favShops, id)) return 'fav';
  } else {
    if (hasId(p.banDishes, id)) return 'ban';
    if (hasId(p.favDishes, id)) return 'fav';
  }
  return '';
}

function noteOf(prefs, kind, id) {
  const p = normalizePrefs(prefs);
  const map = kind === 'shops' ? p.notes.shops : p.notes.dishes;
  return map[String(id)] || '';
}

function toggleMark(prefs, kind, id, mark) {
  const p = normalizePrefs(prefs);
  const favKey = kind === 'shops' ? 'favShops' : 'favDishes';
  const banKey = kind === 'shops' ? 'banShops' : 'banDishes';
  const n = Number(id);
  if (mark === 'fav') {
    p[favKey] = toggleId(p[favKey], n);
    p[banKey] = p[banKey].filter((x) => x !== n);
  } else if (mark === 'ban') {
    p[banKey] = toggleId(p[banKey], n);
    p[favKey] = p[favKey].filter((x) => x !== n);
  }
  return p;
}

function setNote(prefs, kind, id, text) {
  const p = normalizePrefs(prefs);
  const map = kind === 'shops' ? p.notes.shops : p.notes.dishes;
  const note = String(text || '').trim().slice(0, NOTE_MAX);
  if (note) map[String(id)] = note;
  else delete map[String(id)];
  return p;
}

function relaxRandom(prefs) {
  const p = normalizePrefs(prefs);
  p.random.budgetCap = 0;
  p.random.avoidSpicy = false;
  p.random.avoidSoupNoodle = false;
  p.random.excludeRecent = false;
  return p;
}

module.exports = {
  NOTE_MAX,
  defaultPrefs,
  normalizePrefs,
  markOf,
  noteOf,
  toggleMark,
  setNote,
  relaxRandom
};
