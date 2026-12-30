/**
 * 轻量交互反馈：触感与弹层离场。
 * 只使用微信小程序 API，失败时静默忽略。
 */
const EXIT_MS = 200;

function hapticLight() {
  try { wx.vibrateShort({ type: 'light' }); } catch (_) { /* 设备或不支持时忽略 */ }
}

function hapticMedium() {
  try { wx.vibrateShort({ type: 'medium' }); } catch (_) {
    try { wx.vibrateShort({ type: 'light' }); } catch (e) { /* 设备或不支持时忽略 */ }
  }
}

function readPath(obj, path) {
  if (!path || path.indexOf('.') < 0) return obj ? obj[path] : undefined;
  const parts = path.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length; i++) {
    if (cur == null) return undefined;
    cur = cur[parts[i]];
  }
  return cur;
}

function clearTimer(page, key) {
  if (page[key]) {
    clearTimeout(page[key]);
    page[key] = null;
  }
  page[key + 'Done'] = null;
}

/** 页面切到后台时用：离场动画没播完就直接收尾。只清定时器会让弹层停在 leaving 状态，再也关不掉。 */
function finishExit(page, key) {
  const done = page[key] ? page[key + 'Done'] : null;
  clearTimer(page, key);
  if (done) done();
}

/** 先打上 leaving，再在离场动画结束后真正卸掉节点。 */
function playExit(page, leavingKey, timerKey, finish) {
  if (readPath(page.data, leavingKey)) return;
  const patch = {};
  patch[leavingKey] = true;
  page.setData(patch);
  clearTimer(page, timerKey);
  page[timerKey + 'Done'] = finish;
  page[timerKey] = setTimeout(() => {
    page[timerKey] = null;
    page[timerKey + 'Done'] = null;
    finish();
  }, EXIT_MS);
}

module.exports = { hapticLight, hapticMedium, playExit, finishExit, clearTimer, EXIT_MS };
