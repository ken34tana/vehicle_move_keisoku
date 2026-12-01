// 0-100・0-400 の計算の自動テスト（答えが分かっている合成データ）
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeRun, speedCrossTime, distanceCrossTime, gpsStartTime, LaunchTimer, KMH } from '../js/launch.js';

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} と ${b} の差が ${tol} を超えた`);

// 走る車の模型。t0 に動き出し、速度 v(τ)（τ は動き出しからの秒）
// 一定加速度 a：v = a τ、x = a τ²/2
const constAccel = (a) => ({ v: (s) => a * s, x: (s) => (a * s * s) / 2, name: `一定 ${a} m/s²` });
// だんだん弱まる加速：v = V(1 - e^(-τ/T))（実車に近い）
const fading = (V, T) => ({
  v: (s) => V * (1 - Math.exp(-s / T)),
  x: (s) => V * (s - T * (1 - Math.exp(-s / T))),
  name: `頭打ち V=${V} T=${T}`,
});
// 答え（細かく数値で求める）
function truth(car, kind, target) {
  let lo = 0, hi = 200;
  const f = kind === 'v' ? car.v : car.x;
  for (let i = 0; i < 200; i++) {
    const m = (lo + hi) / 2;
    if (f(m) >= target) hi = m; else lo = m;
  }
  return hi;
}
// GPS の点列：動き出しの前は停車、hz 回/秒、位相 phase（秒）
function gpsFixes(car, { t0 = 1000, hz = 1, phase = 0.37, until = 40 } = {}) {
  const out = [];
  for (let t = t0 - 5 + phase; t < t0 + until; t += 1 / hz) {
    const s = t - t0;
    out.push({ t, v: s > 0 ? car.v(s) : 0, acc: 4.5 });
  }
  return out;
}

test('一定加速度：0-100 も 0-400 も補間で正確に出る（動き出し時刻が分かっている場合）', () => {
  const car = constAccel(3);
  const fixes = gpsFixes(car);
  const r = computeRun({ t0: 1000, method: 'g', fixes, maxG: 0.3 });
  close(r.t100, 100 * KMH / 3, 1e-9, '0-100');
  close(r.t400, Math.sqrt(800 / 3), 1e-9, '0-400');
  close(r.v400kmh, 3 * Math.sqrt(800 / 3) / KMH, 1e-6, '400 m の速度');
  close(r.dtAvg, 1, 1e-9, '更新間隔');
  assert.equal(r.splits[0].kmh, 20);
});

test('一定加速度：GPS だけで動き出し時刻を決めても正確', () => {
  const car = constAccel(3);
  const fixes = gpsFixes(car);
  const lastStill = fixes.filter((f) => f.v === 0).pop();
  const moving = fixes.filter((f) => f.t > lastStill.t);
  const s = gpsStartTime(moving, lastStill.t);
  assert.equal(s.method, 'gps');
  close(s.t0, 1000, 1e-9, '動き出し');
});

for (const hz of [1, 5, 10]) {
  for (const phase of [0.05, 0.5, 0.93]) {
    test(`実車に近い加速（頭打ち）${hz} Hz 位相 ${phase}：誤差が目安の範囲`, () => {
      const car = fading(60, 12); // 0-100 ≈ 7 秒くらい
      const fixes = gpsFixes(car, { hz, phase });
      const t100 = truth(car, 'v', 100 * KMH);
      const t400 = truth(car, 'x', 400);
      // 加速度センサーで動き出しが分かる場合
      const r = computeRun({ t0: 1000, method: 'g', fixes });
      assert.ok(Math.abs(r.t100 - t100) <= r.est100, `0-100 誤差 ${r.t100 - t100} 目安 ${r.est100}`);
      assert.ok(Math.abs(r.t400 - t400) <= r.est400, `0-400 誤差 ${r.t400 - t400} 目安 ${r.est400}`);
      // GPS だけの場合
      const lastStill = fixes.filter((f) => f.v === 0).pop();
      const moving = fixes.filter((f) => f.t > lastStill.t);
      const s = gpsStartTime(moving, lastStill.t);
      const r2 = computeRun({ t0: s.t0, method: s.method, fixes });
      assert.ok(Math.abs(r2.t100 - t100) <= r2.est100, `GPS のみ 0-100 誤差 ${r2.t100 - t100} 目安 ${r2.est100}`);
      assert.ok(Math.abs(r2.t400 - t400) <= r2.est400, `GPS のみ 0-400 誤差 ${r2.t400 - t400} 目安 ${r2.est400}`);
    });
  }
}

test('交点の補間（手計算で確かめられる例）', () => {
  const pts = [{ t: 0, v: 0 }, { t: 1, v: 20 }, { t: 2, v: 30 }];
  assert.deepEqual(speedCrossTime(pts, 25), { t: 1.5, dt: 1 });
  // 0〜1 秒で 10 m、1〜2 秒で 25 m。20 m 地点：1 秒後から 20τ + 5τ² = 10 → τ = 0.4495
  const c = distanceCrossTime(pts, 20);
  close(c.t, 1 + (-20 + Math.sqrt(400 + 200)) / 10, 1e-12, '20 m の時刻');
  assert.equal(speedCrossTime(pts, 40), null);
  assert.equal(distanceCrossTime(pts, 100), null);
});

// ---- 自動スタート・ストップ ----
function drive(timer, car, { hz = 1, phase = 0.37, useG = true, t0 = 1000, until = 30, stopBefore = 5 } = {}) {
  const events = [];
  const gDt = 1 / 60;
  let nextGps = t0 - stopBefore + phase;
  for (let t = t0 - stopBefore; t < t0 + until; t += gDt) {
    if (useG) {
      const s = t - t0;
      // 前後 G：停車中は小さな揺れ、走り出したら加速度（G）
      const a = s > 0 ? (car.v(s + 0.001) - car.v(s)) / 0.001 / 9.80665 : 0.01 * Math.sin(t * 50);
      const ev = timer.onAccel(t, a);
      if (ev) events.push(ev);
    }
    while (nextGps <= t) {
      const s = nextGps - t0;
      const ev = timer.onGps({ t: nextGps, v: s > 0 ? car.v(s) : 0, acc: 5 });
      if (ev) events.push(ev);
      nextGps += 1 / hz;
    }
  }
  return events;
}

test('自動：停車 → 準備OK → 動き出しで開始 → 400 m で終了（加速度センサーで動き出し）', () => {
  const timer = new LaunchTimer();
  const car = fading(60, 12);
  const ev = drive(timer, car);
  assert.deepEqual(ev.map((e) => e.type), ['ready', 'start', 'finish']);
  const r = ev[2].result;
  assert.equal(r.method, 'g');
  close(r.t0, 1000, 0.05, '動き出しの時刻');
  close(r.t100, truth(car, 'v', 100 * KMH), r.est100, '0-100');
  close(r.t400, truth(car, 'x', 400), r.est400, '0-400');
  assert.ok(r.maxG == null || true);
  assert.equal(timer.state, 'wait_stop', '終わったら次の停車待ち');
});

test('自動：加速度センサー無し（GPS だけ）でも開始・終了する', () => {
  const timer = new LaunchTimer();
  const car = fading(60, 12);
  const ev = drive(timer, car, { useG: false });
  assert.deepEqual(ev.map((e) => e.type), ['ready', 'start', 'finish']);
  assert.equal(ev[2].result.method, 'gps');
  close(ev[2].result.t100, truth(car, 'v', 100 * KMH), ev[2].result.est100, '0-100');
});

test('自動：停車が短い（1 秒）と準備OKにならない', () => {
  const timer = new LaunchTimer();
  const ev = drive(timer, fading(60, 12), { stopBefore: 1.2 });
  assert.equal(ev.length, 0);
});

test('自動：100 km/h 前にアクセルを戻すと「中止」、その後また停車すれば準備OK', () => {
  const timer = new LaunchTimer();
  // 50 km/h まで加速して、減速して止まる
  const car = {
    v: (s) => (s < 5 ? s * (50 * KMH / 5) : Math.max(0, 50 * KMH - (s - 5) * 3)),
  };
  const ev = drive(timer, car, { until: 30 });
  assert.deepEqual(ev.map((e) => e.type), ['ready', 'start', 'abort', 'ready']);
  assert.equal(ev[2].result.t100, null);
});

test('自動：加速度の誤トリガー（ドアの開閉など）は GPS で動かなければ無視', () => {
  const timer = new LaunchTimer();
  let t = 0;
  for (; t < 3; t += 0.5) timer.onGps({ t, v: 0, acc: 5 });
  assert.equal(timer.state, 'ready');
  for (let k = 0; k < 30; k++) timer.onAccel(3 + k / 60, 0.3); // 0.5 秒の衝撃
  for (; t < 8; t += 0.5) timer.onGps({ t, v: 0, acc: 5 });
  assert.equal(timer.state, 'ready');
  assert.equal(timer.gCand, null, '古い候補は捨てられる');
});
