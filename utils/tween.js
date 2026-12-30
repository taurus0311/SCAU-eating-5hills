/**
 * 轻量数值插值：统计 KPI 切换时段时平滑过渡。
 * 纯 JS，不依赖微信 API；duration<=0 或 reduced-motion 时直接落到终值。
 */
function easeOutCubic(t) {
  const x = t < 0 ? 0 : (t > 1 ? 1 : t);
  return 1 - Math.pow(1 - x, 3);
}

function toNumber(v) {
  const n = Number(v);
  return isFinite(n) ? n : 0;
}

function prefersReducedMotion(flag) {
  if (flag === true) return true;
  if (flag === false) return false;
  try {
    if (typeof wx !== 'undefined' && wx.getSystemInfoSync) {
      const info = wx.getSystemInfoSync();
      if (info && (info.benchmarkLevel === -2 || info.pixelRatio === 0)) return false;
    }
  } catch (e) { /* 忽略探测失败 */ }
  return false;
}

/**
 * 从 from 插值到 to。
 * onUpdate(value, progress) 在每一帧调用；结束时保证 onUpdate(to, 1)。
 * 返回 cancel 函数。
 */
function tweenNumber(from, to, duration, onUpdate, opts) {
  const start = toNumber(from);
  const end = toNumber(to);
  const ms = toNumber(duration);
  const options = opts || {};
  const reduced = prefersReducedMotion(options.reducedMotion);
  const schedule = options.schedule || function (fn, wait) { return setTimeout(fn, wait); };
  const cancelSchedule = options.cancel || function (id) { clearTimeout(id); };
  const now = options.now || function () { return Date.now(); };

  if (typeof onUpdate !== 'function') return function () {};

  if (reduced || ms <= 0 || start === end) {
    onUpdate(end, 1);
    return function () {};
  }

  const t0 = now();
  let timer = null;
  let stopped = false;

  const tick = () => {
    if (stopped) return;
    const p = Math.min(1, (now() - t0) / ms);
    if (p >= 1) {
      onUpdate(end, 1);
      timer = null;
      return;
    }
    const value = start + (end - start) * easeOutCubic(p);
    onUpdate(value, p);
    timer = schedule(tick, 16);
  };

  tick();
  return function cancel() {
    stopped = true;
    if (timer != null) cancelSchedule(timer);
    timer = null;
  };
}

function formatTweenMoney(cents) {
  const n = Math.round(toNumber(cents));
  return '¥' + (n / 100).toFixed(2);
}

module.exports = {
  easeOutCubic,
  tweenNumber,
  formatTweenMoney,
  prefersReducedMotion
};
