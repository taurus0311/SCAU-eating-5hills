/**
 * 云函数：feedback —— 菜单纠错 / 变动上报。
 *
 * 集合（需在云开发控制台预先创建）：
 *  - menu_feedback        上报记录
 *  - menu_feedback_rate   按 OPENID+日期 的频控
 *
 * 身份只取 cloud.getWXContext().OPENID，忽略客户端传入的用户标识。
 */
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database({ throwOnNotFound: false });

const TYPES = ['价格有误/涨价', '菜品上新', '菜品下架', '档口倒闭/搬迁', '其他信息纠错'];
const DETAIL_MAX = 200;
const NAME_MAX = 40;
const PRICE_MAX = 100000;
const MAX_PER_DAY = 10;
const COOLDOWN_MS = 20 * 1000;

function fail(error) { return { ok: false, error }; }

function today() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function validate(event) {
  if (TYPES.indexOf(event.type) < 0) return fail('上报类型无效');
  const shopId = Number(event.shopId);
  if (!Number.isInteger(shopId) || shopId <= 0 || !event.shopName) return fail('缺少店铺信息');
  const detail = String(event.detail || '').trim();
  if (!detail) return fail('请填写说明');
  if (detail.length > DETAIL_MAX) return fail('说明过长');
  const dishName = String(event.dishName || '').trim();
  if (dishName.length > NAME_MAX) return fail('菜名过长');
  if (event.type === '菜品上新' && !dishName) return fail('上新请填写菜名');
  if ((event.type === '价格有误/涨价' || event.type === '菜品下架') && !event.dishId && !dishName) {
    return fail('请选择或填写菜品');
  }
  let suggestedPrice = null;
  const priceRaw = event.suggestedPrice;
  if (priceRaw !== undefined && priceRaw !== null && String(priceRaw).trim() !== '') {
    const n = Number(String(priceRaw).trim());
    if (!isFinite(n) || n < 0 || n > PRICE_MAX || Math.floor(n) !== n) return fail('价格无效');
    suggestedPrice = n;
  }
  if (event.type === '价格有误/涨价' && suggestedPrice == null) return fail('请填写建议价格');
  return {
    ok: true,
    value: {
      type: event.type,
      hallId: Number(event.hallId) || 0,
      shopId,
      shopName: String(event.shopName).slice(0, NAME_MAX),
      dishId: event.dishId ? Number(event.dishId) : 0,
      dishName,
      suggestedPrice,
      detail,
      menuVersion: Number(event.menuVersion) || 0
    }
  };
}

function hash32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return ('00000000' + (h >>> 0).toString(16)).slice(-8);
}

function rateDocId(openid, day) {
  const raw = openid + '|' + day;
  return 'r' + hash32(raw) + hash32(raw.split('').reverse().join(''));
}

async function submit(event, openid) {
  const checked = validate(event);
  if (!checked.ok) return checked;
  const day = today();
  const rateId = rateDocId(openid, day);
  const now = Date.now();

  const run = async (tx) => {
    const rateDoc = await tx.collection('menu_feedback_rate').doc(rateId).get();
    const rate = rateDoc && rateDoc.data ? rateDoc.data : { count: 0, lastAt: 0 };
    if ((rate.count || 0) >= MAX_PER_DAY) return fail('今天上报次数已用完');
    if (rate.lastAt && now - rate.lastAt < COOLDOWN_MS) return fail('提交太频繁，请稍后再试');
    await tx.collection('menu_feedback_rate').doc(rateId).set({
      data: { openid, day, count: (rate.count || 0) + 1, lastAt: now }
    });
    const row = Object.assign({}, checked.value, {
      status: 'pending',
      openid,
      createdAt: now
    });
    await tx.collection('menu_feedback').add({ data: row });
    return { ok: true };
  };

  const gated = typeof db.runTransaction === 'function'
    ? await db.runTransaction(run)
    : await run(db);
  if (!gated || !gated.ok) return gated || fail('提交失败');
  return { ok: true };
}

exports.main = async (event) => {
  try {
    const wxContext = cloud.getWXContext();
    const openid = wxContext && wxContext.OPENID;
    if (!openid) return fail('无法识别用户');
    if (event.action === 'submit') return await submit(event || {}, openid);
    return fail('未知操作');
  } catch (e) {
    console.error('feedback error', e);
    return fail('服务异常，请稍后再试');
  }
};

exports.validate = validate;
