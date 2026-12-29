/**
 * 点赞/点踩（每日一票制）—— 微信云开发版。
 *
 * 后端：云函数 cloudfunctions/likes（不需要 request 合法域名，真机直接可用）。
 * 投票者身份由云函数读取微信 OPENID，客户端不再上报可伪造的 voter。
 *
 * 每日一票制：每人每目标每天可点一次，跨天自动重置（按设备本地日期）。
 *
 * 省额度设计：
 *  - 汇总数据（全部店铺+菜品的赞踩计数）本地缓存 24 小时，且跨天强制刷新，每天每台设备只拉 1 次
 *  - 投票本地即时生效（变色 +1），进待上报队列
 *  - 队列 30 秒去抖一次性批量上报，同一目标当天反复点只报最终状态
 *  - 上报失败保留队列（写入本地存储），下次触发时重试
 */
const config = require('../config');

const SUMMARY_KEY = 'hc_likes_summary';   // { fetchedAt, day, data: { 's:87': {up,down}, ... } }
const MY_VOTES_KEY = 'hc_my_votes';       // { day: '2026-12-09', votes: { 'd:833': 1 | -1 } }
const PENDING_KEY = 'hc_likes_pending';   // { target: value }
const VOTER_KEY = 'hc_voter_id';
const SUMMARY_TTL = 24 * 60 * 60 * 1000;
const FLUSH_DELAY = 30 * 1000;
const MAX_PENDING = 200;
const MAX_BATCH = 50;                     // 与云函数 MAX_ITEMS 对齐

/** 本地日期 YYYY-MM-DD（跨天即重置投票资格） */
function today() {
  const d = new Date();
  const p = (n) => (n < 10 ? '0' + n : '' + n);
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

let _cloudInited = false;
let _myVotes = null;      // 内存缓存（当天）
let _myVotesDay = '';     // _myVotes 对应的日期
let _summary = null;      // 内存缓存 { fetchedAt, day, data }，data 为服务端原始计数
let _pending = null;      // 待上报 map target -> value
let _flushTimer = null;
let _fetching = null;     // 进行中的 summary 拉取 Promise
let _flushing = null;     // 进行中的上报 Promise

/* ---------- 云调用 ---------- */

function callCloud(data) {
  if (!_cloudInited && wx.cloud) {
    const opt = {};
    if (config.CLOUD_ENV) opt.env = config.CLOUD_ENV;
    wx.cloud.init(opt);
    _cloudInited = true;
  }
  if (!wx.cloud) return Promise.reject({ errMsg: '基础库过低，不支持云开发' });
  return wx.cloud.callFunction({ name: 'likes', data }).then((res) => {
    const r = res && res.result;
    if (!r || !r.ok) throw { errMsg: (r && r.error) || '云函数返回异常' };
    return r;
  });
}

/* ---------- 本地存储 ---------- */

function voterId() {
  let id = wx.getStorageSync(VOTER_KEY);
  if (!id || typeof id !== 'string' || id.length < 8) {
    const bytes = [];
    for (let i = 0; i < 24; i++) bytes.push(Math.floor(Math.random() * 16).toString(16));
    id = 'v' + bytes.join('');
    try { wx.setStorageSync(VOTER_KEY, id); } catch (e) { /* ignore */ }
  }
  return id;
}

function myVotes() {
  const day = today();
  if (_myVotes && _myVotesDay === day) return _myVotes;
  const stored = wx.getStorageSync(MY_VOTES_KEY) || {};
  if (stored && stored.day === day && stored.votes) {
    _myVotes = stored.votes;            // 今天的票，直接沿用
  } else {
    _myVotes = {};                      // 跨天（或旧格式）→ 清空，重新获得投票资格
    saveMyVotes();
  }
  _myVotesDay = day;
  return _myVotes;
}

function saveMyVotes() {
  try { wx.setStorageSync(MY_VOTES_KEY, { day: today(), votes: _myVotes || {} }); } catch (e) { /* ignore */ }
}

function pendingMap() {
  if (_pending) return _pending;
  const stored = wx.getStorageSync(PENDING_KEY);
  _pending = stored && typeof stored === 'object' ? stored : {};
  return _pending;
}

function savePending() {
  try { wx.setStorageSync(PENDING_KEY, _pending || {}); } catch (e) { /* ignore */ }
}

/* ---------- 汇总（每日一次） ---------- */

function cachedSummary() {
  if (_summary) return _summary;
  _summary = wx.getStorageSync(SUMMARY_KEY) || null;
  if (_summary && _summary.data && !_summary.included) {
    // 旧缓存没有 included 标记：未上报的票继续合并，其余本机票视为已计入服务端计数
    _summary.included = includedAfterFetch();
  }
  return _summary;
}

/** 汇总缓存是否可用：24 小时内 + 是今天的（跨天强制刷新，保证当天投票能同步到最新总数） */
function isFresh(s) {
  return !!(s && s.data && s.day === today() && Date.now() - s.fetchedAt < SUMMARY_TTL);
}

function cloneCounts(data) {
  const out = {};
  Object.keys(data || {}).forEach((k) => {
    out[k] = { up: data[k].up || 0, down: data[k].down || 0 };
  });
  return out;
}

function applyDelta(data, target, from, to) {
  if (!data[target]) data[target] = { up: 0, down: 0 };
  if (from === 1) data[target].up = Math.max(0, data[target].up - 1);
  if (from === -1) data[target].down = Math.max(0, data[target].down - 1);
  if (to === 1) data[target].up += 1;
  if (to === -1) data[target].down += 1;
}

/**
 * 展示用计数 = 服务端缓存 + 尚未体现在该缓存中的本机票。
 * 已上报成功的票记在 summary.included 里，避免首页/排行榜把本机票加两次。
 */
function displayData() {
  const cached = cachedSummary();
  const data = cloneCounts(cached && cached.data);
  const included = (cached && cached.included) || {};
  const mine = myVotes();
  const pending = pendingMap();
  const keys = {};
  Object.keys(mine).forEach((k) => { keys[k] = true; });
  Object.keys(included).forEach((k) => { keys[k] = true; });
  Object.keys(pending).forEach((k) => { keys[k] = true; });
  Object.keys(keys).forEach((k) => {
    const want = pending[k] !== undefined ? pending[k] : (mine[k] || 0);
    const have = included[k] || 0;
    if (want !== have) applyDelta(data, k, have, want);
  });
  return data;
}

function pickTarget(data, target) {
  const agg = (data && data[target]) || { up: 0, down: 0 };
  return { up: agg.up || 0, down: agg.down || 0, my: myVotes()[target] || 0 };
}

function persistSummary(summary) {
  _summary = summary;
  try { wx.setStorageSync(SUMMARY_KEY, summary); } catch (e) { /* ignore */ }
}

function requestSummary() {
  return callCloud({ action: 'summary' }).then((r) => r.summary || {});
}

function includedAfterFetch() {
  const mine = myVotes();
  const pending = pendingMap();
  const included = {};
  Object.keys(mine).forEach((k) => {
    if (pending[k] === undefined) included[k] = mine[k];
  });
  return included;
}

function fetchSummary() {
  if (_fetching) return _fetching;
  _fetching = Promise.resolve()
    .then(() => flush())
    .then(() => requestSummary())
    .then((server) => {
      persistSummary({
        fetchedAt: Date.now(),
        day: today(),
        data: cloneCounts(server),
        included: includedAfterFetch()
      });
      return displayData();
    })
    .catch(() => displayData())
    .then((data) => {
      _fetching = null;
      return data;
    }, (err) => {
      _fetching = null;
      throw err;
    });
  return _fetching;
}

/**
 * 获取汇总。24 小时内直接用缓存；过期则拉取。
 * 返回 Promise<{ up, down, my }>（my: 0/1/-1）。
 */
function get(target) {
  const cached = cachedSummary();
  if (isFresh(cached) && !_fetching) {
    return Promise.resolve(pickTarget(displayData(), target));
  }
  return fetchSummary().then((data) => pickTarget(data, target));
}

/**
 * 全量汇总（首页卡片/排行榜用）：返回 { 's:87': {up,down}, ... }。
 * 与 get() 共用 24h 缓存和进行中的请求。
 */
function all() {
  const cached = cachedSummary();
  if (isFresh(cached) && !_fetching) return Promise.resolve(displayData());
  return fetchSummary();
}

/* ---------- 投票（本地即时 + 批量上报） ---------- */

/**
 * 投票：value = 1 赞 / -1 踩 / 0 取消。
 * 本地立即更新计数并返回最新 { up, down, my }；30 秒后批量上报。
 */
function vote(target, value) {
  const votes = myVotes();
  if (value === 0) delete votes[target]; else votes[target] = value;
  saveMyVotes();

  const pending = pendingMap();
  pending[target] = value;
  savePending();

  if (Object.keys(pending).length > MAX_PENDING) {
    flush();
  } else {
    if (_flushTimer) clearTimeout(_flushTimer);
    _flushTimer = setTimeout(flush, FLUSH_DELAY);
  }
  return pickTarget(displayData(), target);
}

function takeBatch() {
  const pending = pendingMap();
  const keys = Object.keys(pending);
  if (!keys.length) return null;
  const batch = {};
  keys.slice(0, MAX_BATCH).forEach((k) => { batch[k] = pending[k]; });
  keys.slice(0, MAX_BATCH).forEach((k) => { delete pending[k]; });
  savePending();
  return batch;
}

function restoreBatch(batch) {
  const pending = pendingMap();
  Object.keys(batch).forEach((k) => {
    if (pending[k] === undefined) pending[k] = batch[k];
  });
  savePending();
}

function markIncluded(batch) {
  const cached = cachedSummary();
  if (!cached || !cached.data) return;
  const included = Object.assign({}, cached.included || {});
  const data = cloneCounts(cached.data);
  Object.keys(batch).forEach((k) => {
    const from = included[k] || 0;
    const to = batch[k] || 0;
    if (from !== to) applyDelta(data, k, from, to);
    if (to === 0) delete included[k];
    else included[k] = to;
  });
  persistSummary({
    fetchedAt: cached.fetchedAt,
    day: cached.day,
    data,
    included
  });
}

function flush() {
  if (_flushTimer) { clearTimeout(_flushTimer); _flushTimer = null; }
  if (_flushing) return _flushing;
  const batch = takeBatch();
  if (!batch) return Promise.resolve();
  const payload = Object.keys(batch).map((target) => ({ target, value: batch[target] }));
  _flushing = callCloud({ action: 'vote', votes: payload }).then(() => {
    markIncluded(batch);
    _flushing = null;
    if (Object.keys(pendingMap()).length) return flush();
  }).catch(() => {
    restoreBatch(batch);
    _flushing = null;
  });
  return _flushing;
}

/** 退出页面等场景立即上报 */
function flushNow() { return flush(); }

function resetForTest() {
  _cloudInited = false;
  _myVotes = null;
  _myVotesDay = '';
  _summary = null;
  _pending = null;
  _fetching = null;
  _flushing = null;
  if (_flushTimer) { clearTimeout(_flushTimer); _flushTimer = null; }
}

module.exports = { get, all, vote, flushNow, voterId, resetForTest, MAX_BATCH };
