#!/usr/bin/env node
/**
 * 从 data/seed.js 生成云端热更新文件：
 *   dist-cloud/manifest.json
 *   dist-cloud/menu-v<N>.json
 * 维护者把 menu 内容写入云数据库 menu_hot / current。
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const seed = require('../data/seed');
const { validateMenu } = require('../utils/menuSchema');

const checked = validateMenu(seed);
if (!checked.ok) {
  console.error('seed invalid:', checked.error);
  process.exit(1);
}

const outDir = path.join(root, 'dist-cloud');
fs.mkdirSync(outDir, { recursive: true });
const menu = {
  version: seed.version,
  halls: seed.halls,
  shops: seed.shops,
  dishes: seed.dishes
};
const manifest = {
  version: seed.version,
  updatedAt: Date.now(),
  file: 'menu-v' + seed.version + '.json'
};
fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
fs.writeFileSync(path.join(outDir, manifest.file), JSON.stringify(menu) + '\n');
console.log('wrote', path.join('dist-cloud', 'manifest.json'));
console.log('wrote', path.join('dist-cloud', manifest.file));
