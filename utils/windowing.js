/**
 * 搜索长列表分段窗口：超过阈值后按块渲染，离屏块收成固定高度占位。
 */
/* 能被 2 和 3 整除，宽屏多列时每段末行不留空格 */
const CHUNK_SIZE = 42;
const WINDOW_THRESHOLD = 120;
const ROW_RPX = 168;
const WIDE_ROW_PX = 82;

function shouldWindow(count) {
  return (Number(count) || 0) > WINDOW_THRESHOLD;
}

/** 收起段的占位高度，要与该宽度下的实际列数和行高一致，否则滚动会跳。断点同 search.wxss。 */
function placeholderHeight(count, windowWidth) {
  const width = Number(windowWidth) || 375;
  const n = Number(count) || 0;
  if (width < 600) return n * ROW_RPX + 'rpx';
  const cols = width >= 960 ? 3 : (width >= 640 ? 2 : 1);
  return Math.ceil(n / cols) * WIDE_ROW_PX + 'px';
}

function chunkList(list, size) {
  const items = Array.isArray(list) ? list : [];
  const n = size > 0 ? size : CHUNK_SIZE;
  const chunks = [];
  for (let i = 0; i < items.length; i += n) {
    const slice = items.slice(i, i + n);
    chunks.push({
      key: 'chunk-' + chunks.length,
      index: chunks.length,
      start: i,
      items: slice,
      count: slice.length,
      visible: chunks.length < 3
    });
  }
  return chunks;
}

/** 屏幕内的段及其前后各一段展开。暂时没有任何段上报可见时保持原样，不能把正在看的内容收掉。 */
function applyVisibility(chunks, visibleIndexes) {
  const list = Array.isArray(chunks) ? chunks : [];
  const vis = {};
  (visibleIndexes || []).forEach((i) => {
    const n = Number(i);
    if (!isFinite(n)) return;
    vis[n] = true;
    vis[n - 1] = true;
    vis[n + 1] = true;
  });
  if (!Object.keys(vis).length) return list.slice();
  return list.map((chunk, i) => Object.assign({}, chunk, { visible: !!vis[i] }));
}

/** 加载更多会重新分段：已有的段沿用原来的展开状态，新出现的段先展开，等观察器上报后再收。 */
function carryVisibility(chunks, prev) {
  const old = Array.isArray(prev) ? prev : [];
  return chunks.map((chunk, i) => Object.assign({}, chunk, { visible: old[i] ? old[i].visible : true }));
}

function flattenVisible(chunks) {
  const out = [];
  (chunks || []).forEach((chunk) => {
    if (chunk && chunk.visible) {
      (chunk.items || []).forEach((item) => out.push(item));
    }
  });
  return out;
}

module.exports = {
  CHUNK_SIZE,
  WINDOW_THRESHOLD,
  ROW_RPX,
  placeholderHeight,
  shouldWindow,
  chunkList,
  applyVisibility,
  carryVisibility,
  flattenVisible
};
