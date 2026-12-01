// 計算部分の自動テスト（答えが分かっている合成データで確かめる）
// 実行：node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  G, dot, cross, normalize, MOUNT_PRESETS, stationaryStats, upFromOrientation, detectSign,
  buildFrame, setForward, toVehicleG, ForwardLearner, LowPass, PeakHold, haversine, gpsSpeed,
  latLabel, lonLabel,
} from '../js/calc.js';
import { toCsv, CSV_COLUMNS, csvFileName } from '../js/csv.js';

// ---- 合成データの小道具 ----
// 軸 k まわりに角度 th（ラジアン）回す（ロドリゲスの式）
function rot(v, k, th) {
  k = normalize(k);
  const c = Math.cos(th), s = Math.sin(th);
  const kxv = cross(k, v);
  const kdv = dot(k, v);
  return [0, 1, 2].map((i) => v[i] * c + kxv[i] * s + k[i] * kdv * (1 - c));
}
// 端末の 3 軸を車両座標（x前 y左 z上）で表したもの → 車両ベクトルを端末座標へ
function toDev(axes, v) {
  return [dot(axes.x, v), dot(axes.y, v), dot(axes.z, v)];
}
// 端末の向きを作る。基本は「縦置き・画面が運転席向き」から、
// pitch：後ろへ倒す角、roll：画面の中で回す角、yaw：運転席の方へ振る角（度）
function mount({ pitch = 0, roll = 0, yaw = 0 } = {}) {
  let x = [0, -1, 0], y = [0, 0, 1], z = [-1, 0, 0];
  const d = Math.PI / 180;
  // 画面の中で回す（端末 z 軸まわり）
  [x, y] = [rot(x, z, roll * d), rot(y, z, roll * d)];
  // 後ろへ倒す（車両 y 軸まわり）
  [x, y, z] = [x, y, z].map((v) => rot(v, [0, 1, 0], -pitch * d));
  // 運転席の方へ振る（車両 z 軸まわり）
  [x, y, z] = [x, y, z].map((v) => rot(v, [0, 0, 1], yaw * d));
  return { x, y, z };
}
// 平置き（画面が上、上端が前）
function flatMount() {
  return { x: [0, -1, 0], y: [1, 0, 0], z: [0, 0, 1] };
}
// 車の加速度 aG（G、車両座標）→ センサー値（m/s²）。s は端末の符号
function reading(axes, aG, s = 1) {
  const a = [aG[0] * G, aG[1] * G, aG[2] * G + G];
  return toDev(axes, a).map((v) => v * s);
}
// 端末の向きから beta, gamma（度）を作る（W3C の決めの逆算）
function betaGamma(axes) {
  const up = toDev(axes, [0, 0, 1]); // 端末座標で見た上
  // W3C：gamma は -90〜90（cosγ ≥ 0）、beta は -180〜180
  let gr = Math.atan2(-up[0], up[2]);
  if (gr > Math.PI / 2) gr -= Math.PI;
  if (gr < -Math.PI / 2) gr += Math.PI;
  const cb = up[2] / Math.cos(gr);
  const beta = (Math.atan2(up[1], cb) * 180) / Math.PI;
  return { beta, gamma: (gr * 180) / Math.PI };
}
const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} と ${b} の差が ${tol} を超えた`);

// ---- ゼロ点合わせ（回転） ----
for (const s of [1, -1]) {
  for (const m of [{ pitch: 0 }, { pitch: 25 }, { pitch: 25, roll: 90 }, { pitch: 10, roll: -90 }, { pitch: 40, roll: 15 }]) {
    test(`ゼロ点合わせ：画面が運転席向き ${JSON.stringify(m)} 符号 ${s}`, () => {
      const axes = mount(m);
      const g0 = reading(axes, [0, 0, 0], s);
      const frame = buildFrame(g0, s, MOUNT_PRESETS.screen_to_driver.fwd);
      for (const aG of [[0.3, 0, 0], [-0.8, 0, 0], [0, 0.5, 0], [0, -0.5, 0], [0.4, -0.7, 0], [0, 0, 0.2]]) {
        const v = toVehicleG(frame, reading(axes, aG, s));
        close(v.lon, aG[0], 1e-9, '前後G');
        close(v.lat, aG[1], 1e-9, '横G');
        close(v.vert, aG[2], 1e-9, '上下G');
      }
    });
  }
}

test('ゼロ点合わせ：平置き・上端が前', () => {
  const axes = flatMount();
  const frame = buildFrame(reading(axes, [0, 0, 0]), 1, MOUNT_PRESETS.flat_top_front.fwd);
  const v = toVehicleG(frame, reading(axes, [0.25, -0.4, 0]));
  close(v.lon, 0.25, 1e-9, '前後G');
  close(v.lat, -0.4, 1e-9, '横G');
});

test('取り付け向きが合わない（前の向きが真上）ときはエラー', () => {
  const axes = mount({ pitch: 0 }); // 縦置き：端末 y が真上
  assert.throws(() => buildFrame(reading(axes, [0, 0, 0]), 1, [0, 1, 0]));
});

test('取り付け向き方式：運転席の方へ 10° 振ると誤差が出る（自動方式で解決する問題の確認）', () => {
  const axes = mount({ pitch: 20, yaw: 10 });
  const frame = buildFrame(reading(axes, [0, 0, 0]), 1, MOUNT_PRESETS.screen_to_driver.fwd);
  const v = toVehicleG(frame, reading(axes, [0.5, 0, 0]));
  close(v.lon, 0.5 * Math.cos((10 * Math.PI) / 180), 1e-9, '前後G');
  close(Math.abs(v.lat), 0.5 * Math.sin((10 * Math.PI) / 180), 1e-9, '横G（漏れ）');
});

// ---- 符号の判定 ----
for (const s of [1, -1]) {
  for (const m of [{ pitch: 0 }, { pitch: 30, roll: 20 }, { pitch: 60, roll: -90 }]) {
    test(`符号の判定 ${JSON.stringify(m)} 符号 ${s}`, () => {
      const axes = mount(m);
      const { beta, gamma } = betaGamma(axes);
      const up = upFromOrientation(beta, gamma);
      const trueUp = toDev(axes, [0, 0, 1]);
      close(dot(up, trueUp), 1, 1e-6, '傾きセンサーから求めた上');
      assert.equal(detectSign(reading(axes, [0, 0, 0], s), beta, gamma), s);
    });
  }
}
test('符号の判定：傾きセンサーが無ければ 0（判断できない）', () => {
  assert.equal(detectSign([0, 9.8, 0], null, null), 0);
});

// ---- 前方向の自動学習 ----
for (const s of [1, -1]) {
  for (const m of [{ pitch: 20, yaw: 25 }, { pitch: 35, roll: 90, yaw: -15 }]) {
    test(`前方向の自動学習 ${JSON.stringify(m)} 符号 ${s}`, () => {
      const axes = mount(m);
      const frame = buildFrame(reading(axes, [0, 0, 0], s), s, null);
      const L = new ForwardLearner(frame);
      let fwd = null;
      let t = 0;
      // 1 秒停車（少し揺れ）→ 0.3 G で加速
      for (; t < 1; t += 1 / 60) fwd = L.push(t, reading(axes, [0.005 * Math.sin(t * 40), 0, 0], s)) || fwd;
      assert.equal(fwd, null, '停車中には決まらない');
      for (; t < 3.5 && !fwd; t += 1 / 60) {
        fwd = L.push(t, reading(axes, [0.3 + 0.02 * Math.sin(t * 30), 0.01 * Math.sin(t * 17), 0], s));
      }
      assert.ok(fwd, '加速で前方向が決まる');
      setForward(frame, fwd);
      const v = toVehicleG(frame, reading(axes, [0.2, 0.6, 0], s));
      close(v.lon, 0.2, 0.01, '前後G');
      close(v.lat, 0.6, 0.01, '横G');
    });
  }
}
test('前方向の自動学習：曲がりながら（向きがばらばら）は決めない', () => {
  const axes = mount({ pitch: 20 });
  const frame = buildFrame(reading(axes, [0, 0, 0]), 1, null);
  const L = new ForwardLearner(frame);
  let fwd = null;
  for (let t = 0; t < 4; t += 1 / 60) {
    const th = t * 3; // 向きがぐるぐる変わる
    fwd = L.push(t, reading(axes, [0.3 * Math.cos(th), 0.3 * Math.sin(th), 0])) || fwd;
  }
  assert.equal(fwd, null);
});

// ---- ローパスフィルタ ----
test('ローパス：ステップ入力で、時定数の時刻に 63.2%', () => {
  for (const dt of [1 / 60, 1 / 100, 0.013]) {
    const f = new LowPass(0.15);
    f.step(0, dt);
    let y = 0;
    const n = Math.round(0.15 / dt);
    for (let i = 0; i < n; i++) y = f.step(1, dt);
    close(y, 1 - Math.exp((-n * dt) / 0.15), 1e-9, `dt=${dt}`);
    close(y, 0.632, 0.02, `dt=${dt} おおよそ`);
  }
});
test('ローパス：サンプル間隔がばらついても同じ時刻なら同じ値', () => {
  const a = new LowPass(0.2), b = new LowPass(0.2);
  a.step(0, 0); b.step(0, 0);
  let ya = 0, yb = 0;
  for (let i = 0; i < 60; i++) ya = a.step(1, 1 / 60);
  const dts = [];
  let tt = 0;
  while (tt < 1 - 1e-12) { const d = Math.min(1 - tt, [0.01, 0.025, 0.007][dts.length % 3]); dts.push(d); tt += d; }
  for (const d of dts) yb = b.step(1, d);
  close(ya, yb, 1e-9, '1 秒後の値');
});
test('ローパス：なし（時定数 0）は素通し', () => {
  const f = new LowPass(0);
  f.step(0, 0.01);
  assert.equal(f.step(0.7, 0.01), 0.7);
});
test('ローパス：一定の値はそのまま', () => {
  const f = new LowPass(0.4);
  let y;
  for (let i = 0; i < 100; i++) y = f.step(0.5, 1 / 60);
  close(y, 0.5, 1e-12, '一定');
});

// ---- ピーク ----
test('ピーク保持', () => {
  const p = new PeakHold();
  for (const [lo, la] of [[0.3, 0], [-0.9, 0.1], [0.1, 0.6], [0, -0.5], [0.5, 0.5]]) p.update(lo, la);
  assert.deepEqual(
    { a: p.accel, b: p.brake, l: p.left, r: p.right },
    { a: 0.5, b: -0.9, l: 0.6, r: -0.5 },
  );
  close(p.combined, Math.hypot(-0.9, 0.1), 1e-12, '合成');
  p.reset();
  assert.equal(p.combined, 0);
});

// ---- 静止判定 ----
test('静止判定：平均と重力の大きさ', () => {
  const axes = mount({ pitch: 30 });
  const samples = [];
  for (let i = 0; i < 90; i++) samples.push(reading(axes, [0.002 * Math.sin(i), 0, 0]));
  const st = stationaryStats(samples);
  close(st.magG, 1, 0.001, '重力 1G');
  assert.ok(st.stdG < 0.005);
});

// ---- GPS ----
test('距離：緯度 0.001° ≒ 111.2 m', () => {
  close(haversine(35, 139, 35.001, 139), 111.19, 0.05, '距離');
});
test('GPS 速度：coords.speed があればそれ、無ければ位置の差から', () => {
  assert.deepEqual(gpsSpeed(null, { t: 1, lat: 35, lon: 139, speed: 12.5 }), { v: 12.5, src: 'gps' });
  const p = { t: 0, lat: 35, lon: 139, speed: null };
  const f = { t: 1, lat: 35.0001, lon: 139, speed: null };
  const r = gpsSpeed(p, f);
  assert.equal(r.src, 'calc');
  close(r.v, 11.12, 0.01, '速度');
  assert.deepEqual(gpsSpeed(null, { t: 1, lat: 35, lon: 139, speed: -1 }), { v: null, src: null });
});

// ---- 表示 ----
test('表示の文言', () => {
  assert.deepEqual(latLabel(0.351), { dir: '左旋回', val: '0.35' });
  assert.deepEqual(latLabel(-0.351), { dir: '右旋回', val: '0.35' });
  assert.deepEqual(latLabel(-0.001), { dir: '', val: '0.00' });
  assert.equal(lonLabel(0.3), '+0.30');
  assert.equal(lonLabel(-0.3), '-0.30');
  assert.equal(lonLabel(-0.001), '0.00');
});

// ---- CSV ----
test('CSV：列と値', () => {
  const rec = { startedAt: Date.UTC(2026, 11, 1, 8, 30, 5) };
  const rows = [
    [0, 0.1, -0.2, 0.09, -0.19, null, null, null, null, null, null, 0],
    [0.0167, 0.12345, 0, 0.1, 0, 36.04, 'gps', 35.1234567, 139.7654321, 5, 1764577805000, 1],
  ];
  const lines = toCsv(rec, rows).trim().split('\r\n');
  assert.equal(lines[0], CSV_COLUMNS.join(','));
  assert.equal(lines.length, 3);
  const c1 = lines[1].split(',');
  assert.equal(c1.length, CSV_COLUMNS.length);
  assert.equal(c1[2], '0.1000');
  assert.equal(c1[6], '');
  const c2 = lines[2].split(',');
  assert.deepEqual(c2.slice(2, 13), ['0.1235', '0.0000', '0.1000', '0.0000', '36.04', 'gps', '35.1234567', '139.7654321', '5.0', '1764577805000', '1']);
  assert.match(csvFileName(rec), /^vmk_\d{8}_\d{6}\.csv$/);
});

// ---- 版番号のそろい ----
test('版番号：js/version.js と sw.js が同じ', () => {
  const v1 = fs.readFileSync(new URL('../js/version.js', import.meta.url), 'utf8').match(/'(\d+\.\d+\.\d+)'/)[1];
  const v2 = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8').match(/VERSION = '(\d+\.\d+\.\d+)'/)[1];
  assert.equal(v1, v2);
});

// ---- オフライン用に取り込むファイルが全部ある ----
test('sw.js の FILES がすべて存在し、公開対象の JS をもれなく含む', () => {
  const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  const files = [...sw.matchAll(/'\.\/([^']*)'/g)].map((m) => m[1]).filter(Boolean);
  for (const f of files) assert.ok(fs.existsSync(new URL('../' + f, import.meta.url)), f + ' がない');
  for (const js of fs.readdirSync(new URL('../js/', import.meta.url))) {
    assert.ok(files.includes('js/' + js), 'sw.js に js/' + js + ' がない');
  }
});
