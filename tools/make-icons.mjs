// アイコン画像を作る（公開物には含めない補助）。実行：node tools/make-icons.mjs
// 入っている Chromium（Playwright）でキャンバスに描いて PNG にする
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import fs from 'node:fs';

const draw = (size) => {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const s = size / 512;
  g.fillStyle = '#121417';
  g.fillRect(0, 0, size, size);
  const cx = size / 2, cy = size / 2 + 6 * s;
  // 目盛りの円
  g.strokeStyle = '#2f363e';
  g.lineWidth = 10 * s;
  for (const r of [70, 140]) { g.beginPath(); g.arc(cx, cy, r * s, 0, Math.PI * 2); g.stroke(); }
  // 十字
  g.beginPath(); g.moveTo(cx - 190 * s, cy); g.lineTo(cx + 190 * s, cy); g.moveTo(cx, cy - 190 * s); g.lineTo(cx, cy + 190 * s); g.stroke();
  // 摩擦円
  g.strokeStyle = '#f2b134'; g.lineWidth = 12 * s; g.setLineDash([34 * s, 22 * s]);
  g.beginPath(); g.arc(cx, cy, 185 * s, 0, Math.PI * 2); g.stroke(); g.setLineDash([]);
  // 軌跡
  g.strokeStyle = '#4cc2ff'; g.lineWidth = 18 * s; g.lineCap = 'round'; g.lineJoin = 'round';
  g.beginPath(); g.moveTo(cx, cy); g.quadraticCurveTo(cx + 10 * s, cy - 120 * s, cx - 60 * s, cy - 120 * s);
  g.quadraticCurveTo(cx - 130 * s, cy - 110 * s, cx - 120 * s, cy - 40 * s); g.stroke();
  // 点
  g.fillStyle = '#4cc2ff'; g.beginPath(); g.arc(cx - 120 * s, cy - 40 * s, 34 * s, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#fff'; g.beginPath(); g.arc(cx - 120 * s, cy - 40 * s, 13 * s, 0, Math.PI * 2); g.fill();
  return c.toDataURL('image/png');
};

const b = await chromium.launch();
const p = await b.newPage();
for (const size of [180, 192, 512]) {
  const url = await p.evaluate(draw, size);
  fs.writeFileSync(new URL(`../icons/icon-${size}.png`, import.meta.url), Buffer.from(url.split(',')[1], 'base64'));
  console.log('icons/icon-' + size + '.png');
}
await b.close();
