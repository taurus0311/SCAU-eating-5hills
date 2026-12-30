/**
 * 窗口断点、胶囊避让、玻璃降级与趋势标签疏化。
 * 不依赖页面实例；微信 API 缺失时回落到安全默认值，便于脚本校验。
 */
const CLOUD_TIMEOUT_MS = 4500;

const DEFAULT_WINDOW = {
  windowWidth: 375,
  windowHeight: 667,
  screenHeight: 667,
  statusBarHeight: 20,
  pixelRatio: 2,
  safeArea: { top: 20, bottom: 667, left: 0, right: 375 }
};

function wxApi() {
  return typeof wx !== 'undefined' ? wx : null;
}

function getWindowInfo() {
  const api = wxApi();
  try {
    if (api && typeof api.getWindowInfo === 'function') {
      const info = api.getWindowInfo();
      if (info && info.windowWidth) return info;
    }
  } catch (e) { /* 低版本回落 */ }
  try {
    if (api && typeof api.getSystemInfoSync === 'function') {
      const info = api.getSystemInfoSync();
      if (info && info.windowWidth) return info;
    }
  } catch (e2) { /* 继续用默认值 */ }
  return Object.assign({}, DEFAULT_WINDOW);
}

function defaultMenuButton(win) {
  const width = (win && win.windowWidth) || DEFAULT_WINDOW.windowWidth;
  const status = (win && win.statusBarHeight) || DEFAULT_WINDOW.statusBarHeight;
  return {
    width: 87,
    height: 32,
    top: status + 6,
    bottom: status + 38,
    left: width - 97,
    right: width - 10
  };
}

function getMenuButton(win) {
  const api = wxApi();
  try {
    if (api && typeof api.getMenuButtonBoundingClientRect === 'function') {
      const rect = api.getMenuButtonBoundingClientRect();
      if (rect && rect.width && rect.height && rect.left) return rect;
    }
  } catch (e) { /* 使用默认胶囊 */ }
  return defaultMenuButton(win || getWindowInfo());
}

function breakpointOf(width) {
  const w = Number(width) || DEFAULT_WINDOW.windowWidth;
  if (w <= 360) return 'compact';
  if (w <= 599) return 'phone';
  if (w <= 899) return 'foldable';
  return 'tablet';
}

function getNavMetrics() {
  const win = getWindowInfo();
  const menu = getMenuButton(win);
  const windowWidth = win.windowWidth || DEFAULT_WINDOW.windowWidth;
  const windowHeight = win.windowHeight || DEFAULT_WINDOW.windowHeight;
  const statusBarHeight = win.statusBarHeight || DEFAULT_WINDOW.statusBarHeight;
  const gap = Math.max(4, (menu.top || statusBarHeight) - statusBarHeight);
  const navBarHeight = gap * 2 + (menu.height || 32);
  const capsuleRightPad = Math.max(12, windowWidth - (menu.left || (windowWidth - 97)) + 8);
  const screenHeight = win.screenHeight || windowHeight;
  const safeBottom = win.safeArea && win.safeArea.bottom != null
    ? Math.max(0, screenHeight - win.safeArea.bottom)
    : 0;
  return {
    windowWidth,
    windowHeight,
    statusBarHeight,
    navBarHeight,
    headerHeight: statusBarHeight + navBarHeight,
    menuButton: menu,
    capsuleRightPad,
    searchRowTop: menu.top || (statusBarHeight + 6),
    searchRowHeight: menu.height || 32,
    breakpoint: breakpointOf(windowWidth),
    safeAreaBottom: safeBottom,
    wide: windowWidth >= 600,
    shopSplit: windowWidth >= 720,
    cartSplit: windowWidth >= 720,
    statsBento: windowWidth >= 680,
    searchGrid: windowWidth >= 640
  };
}

function shouldDowngradeGlass(info) {
  const level = info && info.benchmarkLevel;
  return typeof level === 'number' && level > 0 && level < 20;
}

function detectGlassDowngrade(done) {
  const cb = typeof done === 'function' ? done : function () {};
  const api = wxApi();
  if (!api || typeof api.getDeviceBenchmarkInfo !== 'function') {
    cb(false, { benchmarkLevel: -1 });
    return;
  }
  try {
    api.getDeviceBenchmarkInfo({
      success(res) {
        cb(shouldDowngradeGlass(res), res || {});
      },
      fail() {
        cb(false, { benchmarkLevel: -1 });
      }
    });
  } catch (e) {
    cb(false, { benchmarkLevel: -1 });
  }
}

function onWindowResize(handler) {
  const api = wxApi();
  if (!api || typeof api.onWindowResize !== 'function' || typeof handler !== 'function') {
    return function () {};
  }
  api.onWindowResize(handler);
  return function () {
    if (typeof api.offWindowResize === 'function') api.offWindowResize(handler);
  };
}

function pageLayoutData(extra) {
  const metrics = getNavMetrics();
  let noGlass = false;
  try {
    const app = typeof getApp === 'function' ? getApp() : null;
    noGlass = !!(app && app.globalData && app.globalData.noGlass);
  } catch (e) { /* 非页面栈 */ }
  return Object.assign({
    layoutBp: metrics.breakpoint,
    layoutWide: metrics.wide,
    shopSplit: metrics.shopSplit,
    cartSplit: metrics.cartSplit,
    statsBento: metrics.statsBento,
    searchGrid: metrics.searchGrid,
    windowWidth: metrics.windowWidth,
    statusBarHeight: metrics.statusBarHeight,
    navBarHeight: metrics.navBarHeight,
    headerHeight: metrics.headerHeight,
    navPadRight: metrics.capsuleRightPad,
    noGlass: noGlass
  }, extra || {});
}

function todayKey(now) {
  const d = now || new Date();
  const p = (n) => (n < 10 ? '0' + n : '' + n);
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

/**
 * 月视图 28–31 根柱时疏化数值标签。
 * 一个「¥46.00」大约占 3–4 根柱宽，任意两个标签至少隔 TREND_LABEL_GAP 根柱，才不会叠在一起。
 * 名额按优先级分配：点中的柱 > 峰值 > 今天 > 最近有花费的柱 > 等距补位；离已选标签太近的让位。
 * showLabel 标记每 5 天一个的日期刻度，供宽屏整月不滚动时使用。
 */
const TREND_DENSE_FROM = 20;
const TREND_LABEL_GAP = 5;

function pickTrendLabels(list, activeKey, today) {
  const picked = [];
  const tryPick = (i) => {
    if (i < 0 || !list[i] || !list[i].valueText) return;
    if (picked.every((p) => Math.abs(p - i) >= TREND_LABEL_GAP)) picked.push(i);
  };
  if (activeKey) tryPick(list.findIndex((b) => b && b.key === activeKey));
  list.forEach((b, i) => { if (b && b.peak) tryPick(i); });
  if (today) tryPick(list.findIndex((b) => b && b.key === today));
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i] && list[i].valueText) { tryPick(i); break; }
  }
  list.forEach((b, i) => tryPick(i));
  return picked;
}

function thinTrendLabels(bars, opts) {
  const list = Array.isArray(bars) ? bars : [];
  const options = opts || {};
  const activeKey = options.activeKey || '';
  const dense = list.length >= TREND_DENSE_FROM;
  const picked = dense ? pickTrendLabels(list, activeKey, options.todayKey || '') : null;
  return list.map((bar, i) => {
    const item = bar || {};
    return Object.assign({}, item, {
      showValue: !!item.valueText && (!dense || picked.indexOf(i) >= 0),
      showLabel: !dense || i % 5 === 0,
      active: !!(activeKey && item.key === activeKey)
    });
  });
}

function withTimeout(promise, ms, message) {
  const timeout = ms || CLOUD_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject({ errMsg: message || '网络超时，请稍后再试' });
    }, timeout);
    Promise.resolve(promise).then((value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    }, (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
  });
}

module.exports = {
  CLOUD_TIMEOUT_MS,
  TREND_LABEL_GAP,
  DEFAULT_WINDOW,
  getWindowInfo,
  getMenuButton,
  breakpointOf,
  getNavMetrics,
  shouldDowngradeGlass,
  detectGlassDowngrade,
  onWindowResize,
  pageLayoutData,
  todayKey,
  thinTrendLabels,
  withTimeout
};
