/**
 * 搜索关键字分段高亮：纯文本切片，不用 rich-text。
 */
function splitHighlight(text, keyword) {
  const src = String(text || '');
  const needle = String(keyword || '').trim();
  if (!src) return [{ text: '', hit: false, key: 'e0' }];
  if (!needle) return [{ text: src, hit: false, key: 't0' }];

  const lower = src.toLowerCase();
  const n = needle.toLowerCase();
  const parts = [];
  let i = 0;
  let seq = 0;
  while (i < src.length) {
    const at = lower.indexOf(n, i);
    if (at < 0) {
      parts.push({ text: src.slice(i), hit: false, key: 'p' + seq });
      break;
    }
    if (at > i) {
      parts.push({ text: src.slice(i, at), hit: false, key: 'p' + seq });
      seq += 1;
    }
    parts.push({ text: src.slice(at, at + needle.length), hit: true, key: 'p' + seq });
    seq += 1;
    i = at + needle.length;
    if (!needle.length) break;
  }
  return parts.length ? parts : [{ text: src, hit: false, key: 't0' }];
}

module.exports = { splitHighlight };
