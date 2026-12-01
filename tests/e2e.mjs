// 画面の通しテスト：Playwright（Chromium）を iPhone サイズで動かし、
// 加速度センサー・傾きセンサー・GPS に偽の値を流して確かめる。スクリーンショットは screenshots/ へ。
// 実行：node tests/e2e.mjs
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const { chromium, devices } = createRequire(import.meta.url)('playwright');
const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const SHOTS = path.join(ROOT, 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });

// ---- 簡単な Web サーバー（版番号の差し替えができる：版の入れ替えの確認用） ----
let versionOverride = null;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/app/, '');
  if (p === '' || p.endsWith('/')) p += 'index.html';
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    res.writeHead(404);
    return res.end('not found');
  }
  let body = fs.readFileSync(f);
  if (versionOverride && (p === '/sw.js' || p === '/js/version.js')) {
    body = body.toString().replace(/'\d+\.\d+\.\d+'/, `'${versionOverride}'`);
  }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'max-age=600' });
  res.end(body);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
// GitHub Pages と同じく、サブフォルダ（/app/）に置いた形で開く
const BASE = `http://127.0.0.1:${server.address().port}/app/`;

// ---- 偽のセンサー（ページの中で動く） ----
// 取り付け：画面が運転席向き、後ろへ 25° 倒し、運転席側へ 8° 振る。符号は iOS で逆の場合を想定して -1
function fakeSensors({ wakeLockOk = true } = {}) {
  const d = Math.PI / 180;
  const nrm = (a) => { const n = Math.hypot(...a); return a.map((v) => v / n); };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const rot = (v, k, th) => {
    k = nrm(k);
    const c = Math.cos(th), s = Math.sin(th), kv = cross(k, v), kd = dot(k, v);
    return [0, 1, 2].map((i) => v[i] * c + kv[i] * s + k[i] * kd * (1 - c));
  };
  let x = [0, -1, 0], y = [0, 0, 1], z = [-1, 0, 0];
  [x, y, z] = [x, y, z].map((v) => rot(v, [0, 1, 0], -25 * d));
  [x, y, z] = [x, y, z].map((v) => rot(v, [0, 0, 1], 0 * d));
  const SIGN = -1;
  const G = 9.80665;
  const st = { a: [0, 0, 0], noise: 0.003 };
  window.__setAccel = (lon, lat) => { st.a = [lon, lat, 0]; };
  // 発進の模型：v = V(1 - e^(-τ/T))（m/s）。__launch() を呼んだ 0.3 秒後に動き出す
  const LV = 80, LT = 6;
  let launchAt = null;
  window.__launch = () => { launchAt = Date.now() / 1000 + 0.3; };
  window.__launchStop = () => { launchAt = null; st.a = [0, 0, 0]; };
  const launchV = () => { if (launchAt == null) return null; const s = Date.now() / 1000 - launchAt; return s > 0 ? LV * (1 - Math.exp(-s / LT)) : 0; };
  window.__launchTruth = () => {
    const t100 = -LT * Math.log(1 - 100 / 3.6 / LV);
    let lo = 0, hi = 60;
    for (let i = 0; i < 100; i++) { const m = (lo + hi) / 2; if (LV * (m - LT * (1 - Math.exp(-m / LT))) >= 400) hi = m; else lo = m; }
    return { t100, t400: hi, t0: launchAt };
  };
  const up = [dot(x, [0, 0, 1]), dot(y, [0, 0, 1]), dot(z, [0, 0, 1])];
  let gr = Math.atan2(-up[0], up[2]);
  if (gr > Math.PI / 2) gr -= Math.PI;
  if (gr < -Math.PI / 2) gr += Math.PI;
  const beta = Math.atan2(up[1], up[2] / Math.cos(gr)) / d;
  const gamma = gr / d;
  let k = 0;
  window.__startFeed = () => setInterval(() => {
    k++;
    const n = () => (Math.sin(k * 1.7) + Math.sin(k * 2.9)) * st.noise;
    if (launchAt != null) { const s = Date.now() / 1000 - launchAt; st.a = [s > 0 ? (LV / LT) * Math.exp(-s / LT) / G : 0, 0, 0]; }
    const a = [(st.a[0] + n()) * G, (st.a[1] + n()) * G, (st.a[2] + 1) * G];
    const r = [dot(x, a), dot(y, a), dot(z, a)].map((v) => v * SIGN);
    window.dispatchEvent(new DeviceMotionEvent('devicemotion', {
      accelerationIncludingGravity: { x: r[0], y: r[1], z: r[2] }, interval: 16,
    }));
    if (k % 6 === 0) window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { alpha: 0, beta, gamma }));
  }, 16);
  // iOS と同じく「許可を求める」関数を用意
  DeviceMotionEvent.requestPermission = async () => 'granted';
  DeviceOrientationEvent.requestPermission = async () => 'granted';

  // 偽の GPS：1 秒に 1 回、北へ向かって走る
  const gps = { cbs: [], lat: 35.0, lon: 139.0, v: 0 };
  window.__setSpeed = (kmh) => { gps.v = kmh / 3.6; };
  navigator.geolocation.watchPosition = (ok) => { gps.cbs.push(ok); return 1; };
  navigator.geolocation.clearWatch = () => {};
  setInterval(() => {
    const lv = launchV();
    if (lv != null) gps.v = lv;
    gps.lat += (gps.v * 1) / 111195;
    const p = { timestamp: Date.now(), coords: { latitude: gps.lat, longitude: gps.lon, speed: gps.v, accuracy: 4.8, heading: 0 } };
    gps.cbs.forEach((f) => f(p));
  }, 1000);

  // 画面を消さない機能（iOS 18.4 以降は使える想定）
  if (wakeLockOk) {
    Object.defineProperty(navigator, 'wakeLock', {
      value: { request: async () => { const t = new EventTarget(); t.release = async () => {}; return t; } },
    });
  } else {
    Object.defineProperty(navigator, 'wakeLock', { value: undefined });
    delete Navigator.prototype.wakeLock;
  }
  // 共有シートの代わり：渡されたファイルの中身を取っておく
  navigator.canShare = () => true;
  navigator.share = async (data) => { window.__shared = { name: data.files[0].name, text: await data.files[0].text() }; };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iphone = { ...devices['iPhone 13'] };
delete iphone.defaultBrowserType;
const results = [];
const ok = (msg) => { results.push('OK  ' + msg); console.log('OK  ' + msg); };

const browser = await chromium.launch();
const ctx = await browser.newContext({ ...iphone, serviceWorkers: 'allow' });
await ctx.addInitScript(fakeSensors);
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

try {
  await page.goto(BASE);
  await page.waitForSelector('#sheetSafety:not([hidden])');
  await sleep(400);
  await page.screenshot({ path: `${SHOTS}/01_安全の注意.png` });
  ok('初回起動で安全の注意が出る');

  await page.click('#btnSafetyOk');
  await page.screenshot({ path: `${SHOTS}/02_開始画面.png` });
  await page.click('#btnStart');
  await page.evaluate(() => window.__startFeed());
  await page.waitForSelector('#startPane[hidden]', { state: 'attached' });
  await sleep(1200);
  await page.screenshot({ path: `${SHOTS}/03_ゼロ点前.png` });
  assert.match(await page.textContent('#notices'), /ゼロ点合わせ/);
  ok('センサー開始後、ゼロ点合わせを促す');

  // ゼロ点合わせ
  await page.click('#btnZero');
  await page.click('#btnZeroGo');
  await page.waitForSelector('#zeroResult .ok', { timeout: 5000 });
  await sleep(300);
  const zr = await page.textContent('#zeroResult');
  assert.match(zr, /反転（自動判定）/, '符号の自動判定');
  await page.screenshot({ path: `${SHOTS}/04_ゼロ点合わせ結果.png` });
  ok('ゼロ点合わせ成功・符号を「反転」と自動判定（偽センサーは符号 -1）');
  await page.click('#sheetZero .close');

  // 止まっている：0 付近
  await sleep(500);
  let cur = await page.evaluate(() => window.__vmk.cur);
  assert.ok(Math.abs(cur.lon) < 0.02 && Math.abs(cur.lat) < 0.02, `停車中は 0 付近: ${JSON.stringify(cur)}`);
  ok(`停車中 前後 ${cur.lon.toFixed(3)} 横 ${cur.lat.toFixed(3)} G`);

  // 記録開始 → 加速 → 左旋回しながらブレーキ → 右旋回
  await page.click('#btnRec');
  await sleep(300);
  await page.evaluate(() => { window.__setAccel(0.35, 0); window.__setSpeed(40); });
  await sleep(1500);
  cur = await page.evaluate(() => window.__vmk.cur);
  assert.ok(Math.abs(cur.lon - 0.35) < 0.02 && Math.abs(cur.lat) < 0.02, `加速: ${JSON.stringify(cur)}`);
  ok(`加速 0.35 G → 表示 前後 ${cur.lon.toFixed(3)} 横 ${cur.lat.toFixed(3)} G`);
  await page.evaluate(() => { window.__setAccel(-0.4, 0.6); window.__setSpeed(60); });
  await sleep(1500);
  cur = await page.evaluate(() => window.__vmk.cur);
  assert.ok(Math.abs(cur.lon + 0.4) < 0.02 && Math.abs(cur.lat - 0.6) < 0.02, `左旋回+ブレーキ: ${JSON.stringify(cur)}`);
  ok(`左旋回 0.6 G＋ブレーキ 0.4 G → 表示 前後 ${cur.lon.toFixed(3)} 横 ${cur.lat.toFixed(3)} G`);
  await page.evaluate(() => { window.__setAccel(0.1, -0.5); });
  await sleep(1100);
  await page.screenshot({ path: `${SHOTS}/05_走行中_記録中.png` });
  const latTxt = await page.textContent('#vLatDir');
  assert.equal(latTxt, '右旋回');
  ok('右旋回で横 G に「右旋回」と出る');
  const pk = await page.evaluate(() => window.__vmk.peaks.toJSON());
  assert.ok(Math.abs(pk.accel - 0.35) < 0.03 && Math.abs(pk.brake + 0.4) < 0.03 && Math.abs(pk.left - 0.6) < 0.03 && Math.abs(pk.right + 0.5) < 0.03, JSON.stringify(pk));
  ok(`ピーク 加速 ${pk.accel.toFixed(2)} 減速 ${pk.brake.toFixed(2)} 左 ${pk.left.toFixed(2)} 右 ${pk.right.toFixed(2)}`);

  // 停車 → 記録停止
  await page.evaluate(() => { window.__setAccel(0, 0); window.__setSpeed(0); });
  await sleep(600);
  await page.click('#btnRec');
  await page.waitForFunction(() => !window.__vmk.recorder.active);
  ok('記録を停止・保存');

  // ピーク消去
  await page.click('#btnPeak');
  const pk2 = await page.evaluate(() => window.__vmk.peaks.toJSON());
  assert.ok(pk2.accel < 0.03 && pk2.combined < 0.03);
  ok('ピーク消去');

  // 記録一覧 → CSV
  await page.click('#btnList');
  await page.waitForSelector('.rec-item');
  await sleep(400);
  await page.screenshot({ path: `${SHOTS}/06_記録一覧.png` });
  await page.click('.rec-item .share');
  await page.waitForFunction(() => document.querySelector('.rec-item .share').textContent.includes('共有する'));
  await page.screenshot({ path: `${SHOTS}/07_CSV準備.png` });
  await page.click('.rec-item .share');
  await page.waitForFunction(() => window.__shared);
  const shared = await page.evaluate(() => window.__shared);
  const lines = shared.text.trim().split('\r\n');
  assert.match(shared.name, /^vmk_\d{8}_\d{6}\.csv$/);
  assert.ok(lines[0].startsWith('t_s,time_iso,long_G,lat_G'));
  assert.ok(lines.length > 200, '行数 ' + lines.length);
  const rows = lines.slice(1).map((l) => l.split(','));
  const gpsNew = rows.filter((r) => r[12] === '1').length;
  const maxLon = Math.max(...rows.map((r) => Number(r[4]) || 0));
  const maxSpd = Math.max(...rows.map((r) => Number(r[6]) || 0));
  assert.ok(Math.abs(maxLon - 0.35) < 0.03, 'CSV の最大前後 G ' + maxLon);
  assert.ok(gpsNew >= 3, 'GPS 更新 ' + gpsNew);
  assert.ok(Math.abs(maxSpd - 60) < 0.5, 'CSV 最高速 ' + maxSpd);
  fs.writeFileSync(`${SHOTS}/sample.csv`, shared.text);
  ok(`CSV：${shared.name}、${lines.length - 1} 行、GPS 更新 ${gpsNew} 回、最大前後 G ${maxLon.toFixed(3)}、最高速 ${maxSpd} km/h`);

  // 削除
  page.once('dialog', (dlg) => dlg.accept());
  await page.click('.rec-item .del');
  await page.waitForSelector('.empty');
  ok('記録の削除');
  await page.click('#sheetList .close');

  // 設定パネル
  await page.click('#btnSettings');
  await sleep(400);
  await page.screenshot({ path: `${SHOTS}/08_設定.png` });
  assert.match(await page.textContent('#verText'), /^v\d+\.\d+\.\d+$/);
  ok('設定パネルに版番号 ' + (await page.textContent('#verText')));
  await page.evaluate(() => document.querySelector('#sheetSettings .sheet-body').scrollTo(0, 9999));
  await page.screenshot({ path: `${SHOTS}/09_設定_下.png` });

  // 自動方式に切り替え → 停車で未決定 → 加速で決定
  await page.click('#setFwdMode button[data-v="auto"]');
  await page.click('#sheetSettings .close');
  await page.click('#btnZero');
  await page.click('#btnZeroGo');
  await page.waitForSelector('#zeroResult .ok', { timeout: 5000 });
  assert.match(await page.textContent('#zeroResult'), /未決定/);
  await page.click('#sheetZero .close');
  await page.screenshot({ path: `${SHOTS}/10_自動方式_前方向未決定.png` });
  await page.evaluate(() => window.__setAccel(0.3, 0));
  await page.waitForFunction(() => window.__vmk.frame && window.__vmk.frame.fwd, null, { timeout: 5000 });
  await sleep(800);
  cur = await page.evaluate(() => window.__vmk.cur);
  assert.ok(Math.abs(cur.lon - 0.3) < 0.02 && Math.abs(cur.lat) < 0.02, JSON.stringify(cur));
  await page.evaluate(() => window.__setAccel(0, -0.4));
  await sleep(1200);
  cur = await page.evaluate(() => window.__vmk.cur);
  assert.ok(Math.abs(cur.lat + 0.4) < 0.02, JSON.stringify(cur));
  ok('自動方式：停車から加速で前方向が決まり、その後の前後・横 G が正しい');
  await page.evaluate(() => window.__setAccel(0, 0));

  // ---- 段階 2：加速タイム ----
  // 取り付け向き方式に戻してゼロ点合わせ
  await page.click('#btnSettings');
  await page.click('#setFwdMode button[data-v="preset"]');
  await page.click('#sheetSettings .close');
  await page.evaluate(() => { window.__setAccel(0, 0); window.__setSpeed(0); });
  await page.click('#btnZero');
  await page.click('#btnZeroGo');
  await page.waitForSelector('#zeroResult .ok', { timeout: 5000 });
  await page.click('#sheetZero .close');
  await page.click('#tabs button[data-mode="launch"]');
  await sleep(1500);
  await page.screenshot({ path: `${SHOTS}/14_加速タイム_停車待ち.png` });
  await page.waitForFunction(() => window.__vmk.launch.state === 'ready', null, { timeout: 8000 });
  await sleep(300);
  await page.screenshot({ path: `${SHOTS}/15_加速タイム_準備OK.png` });
  ok('停車 2 秒で「準備OK」');
  await page.evaluate(() => window.__launch());
  await page.waitForFunction(() => window.__vmk.launch.state === 'running', null, { timeout: 5000 });
  await sleep(3200);
  await page.screenshot({ path: `${SHOTS}/16_加速タイム_計測中.png` });
  ok('発進で自動的に計測開始');
  await page.waitForFunction(() => window.__vmk.lastResult, null, { timeout: 20000 });
  const lr = await page.evaluate(() => ({ r: window.__vmk.lastResult, truth: window.__launchTruth() }));
  await page.evaluate(() => window.__launchStop());
  await sleep(500);
  await page.screenshot({ path: `${SHOTS}/17_加速タイム_結果.png` });
  assert.equal(lr.r.method, 'g');
  // 偽 GPS は届いた時刻を測位時刻にしているので、ページ内のタイマーのずれ程度（±0.1 秒）は許す
  assert.ok(Math.abs(lr.r.t100 - lr.truth.t100) <= lr.r.est100 + 0.1, `0-100 ${lr.r.t100} 真値 ${lr.truth.t100}`);
  assert.ok(Math.abs(lr.r.t400 - lr.truth.t400) <= lr.r.est400 + 0.1, `0-400 ${lr.r.t400} 真値 ${lr.truth.t400}`);
  ok(`結果 0-100 ${lr.r.t100.toFixed(2)} 秒（真値 ${lr.truth.t100.toFixed(2)}、目安 ±${lr.r.est100}）／0-400 ${lr.r.t400.toFixed(2)} 秒（真値 ${lr.truth.t400.toFixed(2)}、目安 ±${lr.r.est400}）／最高 G ${lr.r.maxG.toFixed(2)}`);
  await page.click('#btnPeak'); // 加速タイムでは「履歴・ベスト」
  await page.waitForSelector('#runList .rec-item');
  await sleep(400);
  await page.screenshot({ path: `${SHOTS}/18_加速タイム_履歴.png` });
  assert.match(await page.textContent('#runBest'), new RegExp(lr.r.t100.toFixed(2)));
  ok('履歴とベストに保存');
  await page.click('#sheetRuns .close');
  await page.click('#tabs button[data-mode="g"]');

  // 横向き
  await page.setViewportSize({ width: 844, height: 390 });
  await sleep(500);
  await page.screenshot({ path: `${SHOTS}/11_横向き.png` });
  await page.setViewportSize(iphone.viewport);

  // オフライン起動
  await page.waitForFunction(() => navigator.serviceWorker.controller != null, null, { timeout: 10000 });
  await ctx.setOffline(true);
  await page.reload();
  await page.waitForSelector('#btnStart');
  assert.equal(await page.evaluate(() => self.APP_VERSION), '0.1.0');
  ok('オフラインでも起動する（Service Worker）');
  await ctx.setOffline(false);

  // 版の入れ替え：サーバー側の版を 0.1.1 にする → 更新確認 → 自動で読み込み直し → 新しい版
  versionOverride = '0.1.1';
  const nav = page.waitForEvent('framenavigated', { timeout: 15000 });
  await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update()));
  await nav;
  await page.waitForFunction(() => self.APP_VERSION === '0.1.1', null, { timeout: 15000 });
  await page.waitForSelector('#toast:not([hidden])');
  const toastTxt = await page.textContent('#toast');
  assert.match(toastTxt, /v0\.1\.1 に更新しました/);
  const caches = await page.evaluate(() => caches.keys());
  assert.deepEqual(caches, ['vmk-0.1.1']);
  await page.screenshot({ path: `${SHOTS}/12_版の更新.png` });
  ok('版を上げると自動で新しい版に入れ替わり、古いしまい場所は消える（' + caches.join(',') + '）');
  versionOverride = null;

  // 画面を消さない機能が使えない場合の注意
  const ctx2 = await browser.newContext({ ...iphone });
  await ctx2.addInitScript(fakeSensors, { wakeLockOk: false });
  const p2 = await ctx2.newPage();
  await p2.goto(BASE);
  await p2.click('#btnSafetyOk');
  await p2.click('#btnStart');
  await p2.evaluate(() => window.__startFeed());
  await sleep(800);
  assert.match(await p2.textContent('#notices'), /自動ロック/);
  await p2.screenshot({ path: `${SHOTS}/13_画面ON不可の注意.png` });
  ok('画面を消さない機能が使えないと注意が出る');
  await ctx2.close();

  const real = errors.filter((e) => !/Failed to load resource/.test(e));
  assert.deepEqual(real, [], 'ページのエラー');
  ok('ページのエラーなし');
  console.log(`\n全 ${results.length} 項目 OK`);
} catch (e) {
  await page.screenshot({ path: `${SHOTS}/zz_失敗時.png` }).catch(() => {});
  console.error('失敗:', e.message, '\nページのエラー:', errors);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
