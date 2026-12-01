// 軌跡・ラップの計算の自動テスト（答えが分かっている合成データ）
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  makeProjection, fixesFromRows, tripSummary, lineDirection, lineCrossings, computeLaps,
  lapProfile, timeAtDistance, rampColor, colorRange, thumbnail, interpAt,
} from '../js/track.js';

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} と ${b} の差が ${tol} を超えた`);
const LAT0 = 35.37, LON0 = 138.93;
const P = makeProjection(LAT0, LON0);

// 半径 R の円のコース。ライン（P）は円の一番南、東向きに走り出す
// sOf(t)：時刻 t までに走った距離（m）。GPS は hz 回/秒、位相 phase
function circleFixes(R, sOf, { hz = 1, phase = 0.3, until = 200, stopBefore = 3 } = {}) {
  const out = [];
  for (let t = -stopBefore + phase; t < until; t += 1 / hz) {
    const s = t > 0 ? sOf(t) : 0;
    const th = s / R;
    const [lat, lon] = P.toLatLon(R * Math.sin(th), R - R * Math.cos(th));
    const v = t > 0 ? (sOf(t + 1e-3) - sOf(t)) / 1e-3 : 0;
    out.push({ t, v, lat, lon, acc: 4 });
  }
  return out;
}

test('平面座標：行って戻ると同じ点', () => {
  const [x, y] = P.toXY(35.3712, 138.9345);
  const [la, lo] = P.toLatLon(x, y);
  close(la, 35.3712, 1e-12, '緯度');
  close(lo, 138.9345, 1e-12, '経度');
  close(y, 0.0012 * 111195, 0.5, '北へ 0.0012°');
});

test('一定速度の周回：ラップタイムが 2πR/v（GPS 1 回/秒、いろいろな位相）', () => {
  const R = 150, v = 25;
  for (const phase of [0.05, 0.3, 0.77]) {
    const fixes = circleFixes(R, (t) => v * t, { phase, until: 160 });
    const line = { lat: LAT0, lon: LON0 };
    Object.assign(line, lineDirection(line, fixes));
    close(line.dx, 1, 0.05, '走る向き（東）');
    const laps = computeLaps(fixes, line);
    assert.ok(laps.length >= 3, 'ラップ数 ' + laps.length);
    for (const l of laps) close(l.time, (2 * Math.PI * R) / v, Math.max(l.est, 0.05), `LAP ${l.n}`);
  }
});

test('速さの違う周：遅い周・速い周を見分け、ベストとの差（同じ地点で比較）が出る', () => {
  const R = 150, C = 2 * Math.PI * R;
  // 1 周目 20 m/s、2 周目 25 m/s、3 周目 22 m/s
  const v = [20, 25, 22, 22];
  const sOf = (t) => {
    let s = 0, tt = t;
    for (const vi of v) {
      const T = C / vi;
      if (tt <= T) return s + vi * tt;
      s += C; tt -= T;
    }
    return s + 22 * tt;
  };
  const fixes = circleFixes(R, sOf, { until: 200, hz: 1 });
  const line = { lat: LAT0, lon: LON0 };
  Object.assign(line, lineDirection(line, fixes));
  const laps = computeLaps(fixes, line);
  // ラインからの発進（1 周目）はラップに数えない。次にラインを通過してから LAP 1
  close(laps[0].time, C / 25, 0.1, 'LAP 1');
  close(laps[1].time, C / 22, 0.1, 'LAP 2');
  const best = laps.reduce((m, l) => (l.time < m.time ? l : m));
  assert.equal(best.n, 1);
  // LAP 2 の半周地点で、ベスト（LAP 1）より 0.5C/22 - 0.5C/25 遅れている
  const prof = lapProfile(fixes, best.t0, best.t1);
  const tBestHalf = timeAtDistance(prof, C / 2);
  close(tBestHalf, C / 2 / 25, 0.3, 'ベストの半周の時刻');
  const delta = C / 2 / 22 - tBestHalf;
  close(delta, C / 2 / 22 - C / 2 / 25, 0.3, '半周での差');
  assert.equal(timeAtDistance(prof, 10 * C), null);
});

test('ラインの近くを通っても、横に離れていれば通過にしない', () => {
  const line = { lat: LAT0, lon: LON0, dx: 1, dy: 0 };
  // ラインから北へ 100 m 離れたところを東へ横切る
  const fixes = [];
  for (let t = 0; t < 10; t++) {
    const [lat, lon] = P.toLatLon(-50 + t * 10, 100);
    fixes.push({ t, v: 10, lat, lon });
  }
  assert.equal(lineCrossings(fixes, line).length, 0);
});

test('記録の行から GPS の点を取り出す（測位時刻を使い、重複は捨てる）', () => {
  const st = 1_700_000_000_000;
  const rows = [
    [0.00, 0, 0, 0, 0, null, null, null, null, null, null, 0],
    [0.02, 0, 0, 0.1, 0.2, 36, 'gps', 35, 139, 5, st + 10, 1],
    [0.03, 0, 0, 0.1, 0.2, 36, 'gps', 35, 139, 5, st + 10, 0],
    [1.02, 0, 0, 0.3, -0.1, 54, 'gps', 35.0001, 139, 5, st + 1010, 1],
  ];
  const f = fixesFromRows(rows, st);
  assert.equal(f.length, 2);
  close(f[0].t, 0.01, 1e-9, '時刻');
  close(f[1].v, 15, 1e-9, '速度 m/s');
  assert.equal(f[1].latG, -0.1);
});

test('走行のまとめ：距離・最高速・平均', () => {
  const fixes = [];
  for (let t = 0; t <= 100; t++) {
    const [lat, lon] = P.toLatLon(0, 20 * t);
    fixes.push({ t, v: 20, lat, lon });
  }
  const s = tripSummary(fixes);
  close(s.distance, 2000, 0.5, '距離');
  close(s.vmax, 20, 1e-9, '最高速');
  close(s.vavg, 20, 0.01, '平均');
  // 止まっているときのふらつきは足さない
  const still = [0, 1, 2, 3].map((t) => ({ t, v: 0, lat: LAT0 + (t % 2) * 1e-5, lon: LON0 }));
  assert.ok(tripSummary(still).distance < 0.01);
});

test('色と範囲・小さな絵・補間', () => {
  assert.equal(rampColor(0), 'rgb(59,130,246)');
  assert.equal(rampColor(1), 'rgb(239,68,68)');
  assert.equal(rampColor(0.5), 'rgb(250,204,21)');
  const [lo, hi] = colorRange([...Array(100).keys()]);
  assert.ok(lo >= 4 && lo <= 6 && hi >= 93 && hi <= 95);
  const fx = [0, 1, 2].map((t) => ({ t, v: t, lat: LAT0 + t * 1e-4, lon: LON0 }));
  const th = thumbnail(fx);
  assert.equal(th.length, 3);
  assert.ok(th.every((p) => p[0] >= 0 && p[0] <= 1 && p[1] >= 0 && p[1] <= 1));
  close(interpAt(fx, 1.5, 'v'), 1.5, 1e-12, '補間');
});

test('同じ速さの周なら、途中のどこでもベストとの差はほぼ 0（ラインからの距離の抜けが無い）', () => {
  const R = 40, v = 16;
  for (const phase of [0.1, 0.5, 0.9]) {
    const fixes = circleFixes(R, (t) => v * t, { phase, until: 60 });
    const line = { lat: LAT0, lon: LON0 };
    Object.assign(line, lineDirection(line, fixes));
    const laps = computeLaps(fixes, line);
    const best = laps[0];
    const bp = lapProfile(fixes, best.t0, best.t1);
    const l2 = laps[1];
    for (const frac of [0.2, 0.5, 0.8]) {
      const tEnd = l2.t0 + frac * l2.time;
      const prof = lapProfile(fixes.filter((f) => f.t <= tEnd), l2.t0, tEnd);
      const dist = prof.d[prof.d.length - 1];
      const delta = prof.t[prof.t.length - 1] - timeAtDistance(bp, dist);
      assert.ok(Math.abs(delta) < 0.05, `位相 ${phase}・${frac * 100}% 地点の差 ${delta}`);
    }
  }
});
