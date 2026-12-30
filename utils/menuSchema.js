/**
 * 菜单数据包校验：内置 seed 与云端热更新共用。
 * 纯函数，不依赖微信 API。
 */
function isNonEmptyArray(v) {
  return Array.isArray(v) && v.length > 0;
}

function validateMenu(payload) {
  if (!payload || typeof payload !== 'object') return { ok: false, error: '菜单不是对象' };
  if (typeof payload.version !== 'number' || payload.version < 1 || Math.floor(payload.version) !== payload.version) {
    return { ok: false, error: 'version 无效' };
  }
  if (!isNonEmptyArray(payload.halls) || !isNonEmptyArray(payload.shops) || !isNonEmptyArray(payload.dishes)) {
    return { ok: false, error: 'halls/shops/dishes 必须是非空数组' };
  }
  const hallIds = {};
  for (let i = 0; i < payload.halls.length; i++) {
    const h = payload.halls[i];
    if (!h || typeof h.id !== 'number' || !h.name) return { ok: false, error: '食堂缺少 id/name' };
    if (hallIds[h.id]) return { ok: false, error: '食堂 id 重复' };
    hallIds[h.id] = true;
  }
  const shopIds = {};
  for (let i = 0; i < payload.shops.length; i++) {
    const s = payload.shops[i];
    if (!s || typeof s.id !== 'number' || !s.name || typeof s.hallId !== 'number') {
      return { ok: false, error: '店铺缺少 id/name/hallId' };
    }
    if (!hallIds[s.hallId]) return { ok: false, error: '店铺食堂不存在' };
    if (shopIds[s.id]) return { ok: false, error: '店铺 id 重复' };
    shopIds[s.id] = true;
  }
  const dishIds = {};
  for (let i = 0; i < payload.dishes.length; i++) {
    const d = payload.dishes[i];
    if (!d || typeof d.id !== 'number' || !d.name || typeof d.shopId !== 'number') {
      return { ok: false, error: '菜品缺少 id/name/shopId' };
    }
    if (!shopIds[d.shopId]) return { ok: false, error: '菜品店铺不存在' };
    if (typeof d.price !== 'number' || d.price < 0 || Math.floor(d.price) !== d.price) {
      return { ok: false, error: '菜品价格无效' };
    }
    if (dishIds[d.id]) return { ok: false, error: '菜品 id 重复' };
    dishIds[d.id] = true;
  }
  return { ok: true };
}

function pickActiveMenu(bundled, remote, alreadyValidated) {
  const base = bundled || {};
  if (!remote) return { menu: base, source: 'bundled', version: base.version || 0 };
  if (!alreadyValidated) {
    const checked = validateMenu(remote);
    if (!checked.ok) return { menu: base, source: 'bundled', version: base.version || 0 };
  }
  if ((remote.version || 0) > (base.version || 0)) {
    return { menu: remote, source: 'remote', version: remote.version };
  }
  return { menu: base, source: 'bundled', version: base.version || 0 };
}

module.exports = { validateMenu, pickActiveMenu };
