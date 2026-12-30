/**
 * 云端菜单热更新：先拉版本清单，仅当 remote.version 更高时下载完整菜单。
 * 失败时静默保留当前内置/已缓存菜单。
 */
const config = require('../config');
const store = require('./store');
const { validateMenu } = require('./menuSchema');
const layout = require('./layout');

const SYNC_KEY = 'hc_menu_sync';
const COOLDOWN_MS = 90 * 60 * 1000;

let _cloudInited = false;
let _checking = null;

/* 完整菜单约 300KB，后台下载，弱网下给足时间 */
const PAYLOAD_TIMEOUT_MS = 20000;

function callCloud(data, timeout) {
  if (!_cloudInited && typeof wx !== 'undefined' && wx.cloud) {
    const opt = {};
    if (config.CLOUD_ENV) opt.env = config.CLOUD_ENV;
    wx.cloud.init(opt);
    _cloudInited = true;
  }
  if (typeof wx === 'undefined' || !wx.cloud) {
    return Promise.reject({ errMsg: '当前环境未开通云开发' });
  }
  return layout.withTimeout(
    wx.cloud.callFunction({ name: 'menu', data }).then((res) => {
      const r = res && res.result;
      if (!r || !r.ok) throw { errMsg: (r && r.error) || '云函数返回异常' };
      return r;
    }),
    timeout || layout.CLOUD_TIMEOUT_MS
  );
}

function lastCheck() {
  try {
    return wx.getStorageSync(SYNC_KEY) || {};
  } catch (e) {
    return {};
  }
}

function markChecked() {
  try { wx.setStorageSync(SYNC_KEY, { checkedAt: Date.now() }); } catch (e) { /* ignore */ }
}

function checkForUpdate(opts) {
  const force = opts && opts.force;
  const prev = lastCheck();
  if (!force && prev.checkedAt && Date.now() - prev.checkedAt < COOLDOWN_MS) {
    return Promise.resolve({ ok: true, skipped: true, info: store.menuInfo() });
  }
  if (_checking) return _checking;
  _checking = callCloud({ action: 'manifest' })
    .then((r) => {
      const remoteVersion = r.manifest && r.manifest.version;
      const current = store.menuInfo();
      if (!remoteVersion || remoteVersion <= current.version) {
        markChecked();
        return { ok: true, applied: false, info: current };
      }
      return callCloud({ action: 'payload' }, PAYLOAD_TIMEOUT_MS).then((p) => {
        /* 下载成功才进入冷却；失败时下次启动会重试 */
        markChecked();
        const checked = validateMenu(p.menu);
        if (!checked.ok) return { ok: false, error: checked.error, info: store.menuInfo() };
        const applied = store.applyRemoteMenu(p.menu);
        return Object.assign({ info: store.menuInfo() }, applied);
      });
    })
    .catch((err) => ({
      ok: false,
      error: (err && err.errMsg) || '检查更新失败',
      info: store.menuInfo()
    }))
    .then((result) => {
      _checking = null;
      return result;
    });
  return _checking;
}

function checkInBackground() {
  return checkForUpdate({ force: false }).catch(() => ({ ok: false }));
}

function resetForTest() {
  _cloudInited = false;
  _checking = null;
}

module.exports = { checkForUpdate, checkInBackground, resetForTest, COOLDOWN_MS };
