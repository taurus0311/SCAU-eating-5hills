/**
 * 云函数：likes —— 点赞/点踩（每日一票制）。
 *
 * 集合（需在云开发控制台预先创建）：
 *  - votes       { voter, target, day, value(1/-1), updatedAt }
 *  - vote_counts { target, up, down }
 *
 * action:
 *  - summary  → 全量赞踩计数 { ok, summary: { 's:1': {up,down}, ... } }
 *  - vote     → 批量投票 { ok }，payload: { votes: [{target, value}] }
 *
 * 投票者身份取微信云开发上下文中的 OPENID，忽略客户端传入的 voter。
 *
 * 每日一票制：每人每目标每天一票（day = UTC+8 日期）。
 *   - 当天内改票/取消按旧值算增量，不重复计数；
 *   - 跨天后旧票查不到（day 不同），再点即净增 1，赞踩总数持续累积。
 * 与 Cloudflare Worker 版逻辑对等，价值规则一致（target: s:店铺 / d:菜品 / a:作者）。
 *
 * 事务内只能按文档 _id 做单条读写，因此投票记录和计数文档都使用稳定自定义 id。
 */
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database({ throwOnNotFound: false });
const _ = db.command;

const VOTES = 'votes';
const COUNTS = 'vote_counts';
const TARGET_RE = /^(s|d|a):[0-9a-zA-Z_-]{1,64}$/;
const MAX_ITEMS = 50;
const PARALLEL = 10;
const PAGE = 1000; // 云函数端单次查询上限

function fail(error) { return { ok: false, error }; }

/** 当前日期（UTC+8），格式 YYYY-MM-DD */
function today() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function hash32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return ('00000000' + (h >>> 0).toString(16)).slice(-8);
}

function voteDocId(voter, day, target) {
  const raw = voter + '|' + day + '|' + target;
  return 'v' + hash32(raw) + hash32(raw.split('').reverse().join('')) + hash32(day + '|' + voter);
}

function countDocId(target) {
  return 't_' + String(target).replace(/[^0-9a-zA-Z_-]/g, '_');
}

async function summary() {
  const out = {};
  let skip = 0;
  for (;;) {
    const res = await db.collection(COUNTS).skip(skip).limit(PAGE).get();
    for (const doc of res.data) out[doc.target] = { up: doc.up || 0, down: doc.down || 0 };
    if (res.data.length < PAGE) break;
    skip += PAGE;
  }
  return { ok: true, summary: out };
}

async function findLegacyCountId(target) {
  const id = countDocId(target);
  const byId = await db.collection(COUNTS).doc(id).get();
  if (byId && byId.data) return null;
  const cnt = await db.collection(COUNTS).where({ target }).limit(1).get();
  return cnt.data && cnt.data.length ? cnt.data[0]._id : null;
}

async function applyOneVote(voter, target, value, now, day) {
  const voteId = voteDocId(voter, day, target);
  const countId = countDocId(target);
  const legacyCountId = await findLegacyCountId(target);

  const run = async (tx) => {
    const voteRes = await tx.collection(VOTES).doc(voteId).get();
    const prev = voteRes && voteRes.data ? (voteRes.data.value || 0) : 0;
    const dUp = (value === 1 ? 1 : 0) - (prev === 1 ? 1 : 0);
    const dDown = (value === -1 ? 1 : 0) - (prev === -1 ? 1 : 0);

    if (value === 0) {
      if (voteRes && voteRes.data) await tx.collection(VOTES).doc(voteId).remove();
    } else {
      await tx.collection(VOTES).doc(voteId).set({
        data: { voter, target, day, value, updatedAt: now }
      });
    }

    if (!dUp && !dDown) return;

    let countRef = countId;
    let countRes = await tx.collection(COUNTS).doc(countId).get();
    if ((!countRes || !countRes.data) && legacyCountId) {
      countRef = legacyCountId;
      countRes = await tx.collection(COUNTS).doc(legacyCountId).get();
    }

    if (countRes && countRes.data) {
      const inc = {};
      if (dUp) inc.up = _.inc(dUp);
      if (dDown) inc.down = _.inc(dDown);
      await tx.collection(COUNTS).doc(countRef).update({ data: inc });
    } else {
      await tx.collection(COUNTS).doc(countId).set({
        data: { target, up: dUp > 0 ? 1 : 0, down: dDown > 0 ? 1 : 0 }
      });
    }
  };

  if (typeof db.runTransaction === 'function') {
    await db.runTransaction(run);
    return;
  }
  await run(db);
}

async function vote(event) {
  const wxContext = cloud.getWXContext() || {};
  const voter = wxContext.OPENID;
  if (!voter) return fail('无法识别用户');

  const rawVotes = Array.isArray(event.votes) ? event.votes : [];
  if (!rawVotes.length || rawVotes.length > MAX_ITEMS) return fail('投票内容无效');

  /* 校验 + 同请求内同一目标只保留最后一票 */
  const map = new Map();
  for (const item of rawVotes) {
    if (!item || typeof item !== 'object') return fail('投票内容无效');
    const { target, value } = item;
    if (typeof target !== 'string' || !TARGET_RE.test(target)) return fail('投票内容无效');
    if (value !== 1 && value !== 0 && value !== -1) return fail('投票内容无效');
    map.set(target, value);
  }

  const now = Date.now();
  const day = today();
  /* 目标互不相同，可以分组并行；逐条跑满 50 票会超过云函数默认时限，整批反复重试 */
  const items = Array.from(map);
  for (let i = 0; i < items.length; i += PARALLEL) {
    await Promise.all(items.slice(i, i + PARALLEL)
      .map(([target, value]) => applyOneVote(voter, target, value, now, day)));
  }
  return { ok: true };
}

exports.main = async (event) => {
  try {
    if (event.action === 'summary') return await summary();
    if (event.action === 'vote') return await vote(event);
    return fail('未知操作');
  } catch (e) {
    console.error('likes error', e);
    return fail('服务异常，请稍后再试');
  }
};

exports.MAX_ITEMS = MAX_ITEMS;
