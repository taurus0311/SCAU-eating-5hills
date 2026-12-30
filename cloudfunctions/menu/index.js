/**
 * 云函数：menu —— 读取维护者发布的热更新菜单。
 *
 * 集合 menu_hot，文档 current：
 *  { version, updatedAt, menu: { version, halls, shops, dishes } }
 *
 * action:
 *  - manifest → { ok, manifest: { version, updatedAt } }
 *  - payload  → { ok, menu }
 */
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database({ throwOnNotFound: false });

function fail(error) { return { ok: false, error }; }

async function readCurrent() {
  const res = await db.collection('menu_hot').doc('current').get();
  return res && res.data ? res.data : null;
}

async function readManifest() {
  const res = await db.collection('menu_hot').doc('current').field({ version: true, updatedAt: true }).get();
  return res && res.data ? res.data : null;
}

async function manifest() {
  const doc = await readManifest();
  if (!doc || !doc.version) return fail('暂无云端菜单');
  return { ok: true, manifest: { version: doc.version, updatedAt: doc.updatedAt || 0 } };
}

async function payload() {
  const doc = await readCurrent();
  if (!doc || !doc.menu) return fail('暂无云端菜单');
  return { ok: true, menu: doc.menu };
}

exports.main = async (event) => {
  try {
    if (event.action === 'manifest') return await manifest();
    if (event.action === 'payload') return await payload();
    return fail('未知操作');
  } catch (e) {
    console.error('menu error', e);
    return fail('服务异常，请稍后再试');
  }
};
