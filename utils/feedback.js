/**
 * 菜单纠错上报客户端。
 * 走云函数 feedback，身份由云端 OPENID 识别。
 */
const config = require('../config');
const layout = require('./layout');

const TYPES = ['价格有误/涨价', '菜品上新', '菜品下架', '档口倒闭/搬迁', '其他信息纠错'];
const DETAIL_MAX = 200;
const NAME_MAX = 40;
const PRICE_MAX = 100000;

let _cloudInited = false;

function validateFeedback(payload) {
  const p = payload || {};
  if (TYPES.indexOf(p.type) < 0) return { ok: false, error: '请选择上报类型' };
  const shopId = Number(p.shopId);
  if (!Number.isInteger(shopId) || shopId <= 0 || !p.shopName) return { ok: false, error: '缺少店铺信息' };
  const detail = String(p.detail || '').trim();
  if (!detail) return { ok: false, error: '请填写说明' };
  if (detail.length > DETAIL_MAX) return { ok: false, error: '说明不能超过 200 字' };
  const dishName = String(p.dishName || '').trim();
  if (dishName.length > NAME_MAX) return { ok: false, error: '菜名过长' };
  if (p.type === '菜品上新' && !dishName) return { ok: false, error: '上新请填写菜名' };
  if ((p.type === '价格有误/涨价' || p.type === '菜品下架') && !p.dishId && !dishName) {
    return { ok: false, error: '请选择或填写菜品' };
  }
  let suggestedPrice = null;
  const priceRaw = p.suggestedPrice;
  if (priceRaw !== undefined && priceRaw !== null && String(priceRaw).trim() !== '') {
    const n = Number(String(priceRaw).trim());
    if (!isFinite(n) || n < 0 || n > PRICE_MAX || Math.floor(n) !== n) {
      return { ok: false, error: '价格需为 0 到 1000 元之间的整数分' };
    }
    suggestedPrice = n;
  }
  if (p.type === '价格有误/涨价' && suggestedPrice == null) {
    return { ok: false, error: '请填写建议价格' };
  }
  return {
    ok: true,
    value: {
      type: p.type,
      hallId: Number(p.hallId) || 0,
      shopId,
      shopName: String(p.shopName).slice(0, NAME_MAX),
      dishId: p.dishId ? Number(p.dishId) : 0,
      dishName,
      suggestedPrice,
      detail,
      menuVersion: Number(p.menuVersion) || 0
    }
  };
}

function callCloud(data) {
  if (!_cloudInited && typeof wx !== 'undefined' && wx.cloud) {
    const opt = {};
    if (config.CLOUD_ENV) opt.env = config.CLOUD_ENV;
    wx.cloud.init(opt);
    _cloudInited = true;
  }
  if (typeof wx === 'undefined' || !wx.cloud) {
    return Promise.reject({ errMsg: '当前环境未开通云开发，上报暂不可用' });
  }
  return layout.withTimeout(
    wx.cloud.callFunction({ name: 'feedback', data }).then((res) => {
      const r = res && res.result;
      if (!r || !r.ok) throw { errMsg: (r && r.error) || '云函数返回异常' };
      return r;
    }),
    layout.CLOUD_TIMEOUT_MS,
    '网络较慢，可能已经提交成功，请稍后再试'
  );
}

function submit(payload) {
  const checked = validateFeedback(payload);
  if (!checked.ok) return Promise.reject({ errMsg: checked.error });
  return callCloud(Object.assign({ action: 'submit' }, checked.value)).catch((err) => {
    const msg = (err && (err.errMsg || err.message)) || '网络不可用，请稍后再试';
    throw { errMsg: msg };
  });
}

function resetForTest() {
  _cloudInited = false;
}

module.exports = { TYPES, DETAIL_MAX, validateFeedback, submit, resetForTest };
