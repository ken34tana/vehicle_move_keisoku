// 走行の軌跡まわりの計算（画面に依存しない → 自動テストできる）
//  ・記録から GPS の点列を取り出す
//  ・距離、最高速など走行のまとめ
//  ・ラップ（コントロールラインの通過）と、ベストラップとの差（同じ地点で比較）
//  ・色分け（車速・G）の色
//
// 点（fix）：{ t: 秒, v: m/s, lat, lon, acc, lonG, latG }（lonG, latG はあれば）

const R_EARTH = 6371008.8;
const D2R = Math.PI / 180;

// 基準点 (lat0, lon0) のまわりの平面座標（m）。東が x、北が y。数 km の範囲なら十分正確
export function makeProjection(lat0, lon0) {
  const kx = R_EARTH * Math.cos(lat0 * D2R) * D2R;
  const ky = R_EARTH * D2R;
  return {
    toXY: (lat, lon) => [(lon - lon0) * kx, (lat - lat0) * ky],
    toLatLon: (x, y) => [lat0 + y / ky, lon0 + x / kx],
  };
}

// 記録の行 → GPS の点列。時刻は記録開始からの秒（GPS の測位時刻を使う）
// 行：[t, lonG, latG, lonGf, latGf, speedKmh, src, lat, lon, acc, fixMs, gpsNew]
export function fixesFromRows(rows, startedAt) {
  const out = [];
  for (const r of rows) {
    if (!r[11] || r[7] == null || r[8] == null) continue;
    const t = r[10] != null ? (r[10] - startedAt) / 1000 : r[0];
    if (out.length && t <= out[out.length - 1].t) continue; // 同じ測位の重複など
    out.push({
      t,
      v: r[5] != null ? r[5] / 3.6 : null,
      lat: r[7],
      lon: r[8],
      acc: r[9],
      lonG: Number.isFinite(r[3]) ? r[3] : null,
      latG: Number.isFinite(r[4]) ? r[4] : null,
    });
  }
  return out;
}

// 走行のまとめ
export function tripSummary(fixes) {
  if (!fixes.length) return { distance: 0, duration: 0, vmax: 0, vavg: 0 };
  const P = makeProjection(fixes[0].lat, fixes[0].lon);
  let d = 0;
  let prev = P.toXY(fixes[0].lat, fixes[0].lon);
  let vmax = 0;
  for (let i = 1; i < fixes.length; i++) {
    const p = P.toXY(fixes[i].lat, fixes[i].lon);
    const step = Math.hypot(p[0] - prev[0], p[1] - prev[1]);
    // 止まっているときの GPS のふらつき（精度より小さい動き）は足さない
    const vi = fixes[i].v;
    if (!(vi != null && vi < 0.5 && step < 3)) d += step;
    prev = p;
    if (vi != null && vi > vmax) vmax = vi;
  }
  const duration = fixes[fixes.length - 1].t - fixes[0].t;
  return { distance: d, duration, vmax, vavg: duration > 0 ? d / duration : 0 };
}

// ---- コントロールラインとラップ ----
// line：{ lat, lon, dx, dy }（dx, dy：走る向きの単位ベクトル、東・北。未定なら null）
// 停車中に「ここをライン」で lat, lon を決め、走り出して 20 m 離れた方向を走る向きとする
export function lineDirection(line, fixes, minDist = 20) {
  const P = makeProjection(line.lat, line.lon);
  for (const f of fixes) {
    const [x, y] = P.toXY(f.lat, f.lon);
    const d = Math.hypot(x, y);
    if (d >= minDist) return { dx: x / d, dy: y / d };
  }
  return null;
}

// ラインを通過した時刻の一覧（GPS の 2 点の間を直線で補間）
// gate：ラインの長さの半分（m）、minLap：これより短い間隔の通過は無視（秒）
// minSpeed：これより遅い通過は数えない（停車中の GPS のふらつき・ラインからの発進は通過にしない）
export function lineCrossings(fixes, line, { gate = 30, minLap = 10, minSpeed = 3 } = {}) {
  if (line.dx == null) return [];
  const P = makeProjection(line.lat, line.lon);
  const out = [];
  let prev = null;
  for (const f of fixes) {
    const [x, y] = P.toXY(f.lat, f.lon);
    const s = x * line.dx + y * line.dy; // 走る向きの位置（ラインの手前が負）
    if (prev && prev.s < 0 && s >= 0) {
      const k = -prev.s / (s - prev.s);
      const cx = prev.x + (x - prev.x) * k;
      const cy = prev.y + (y - prev.y) * k;
      const side = Math.abs(cx * line.dy - cy * line.dx); // ラインに沿った横ずれ
      const t = prev.t + (f.t - prev.t) * k;
      const fast = f.v == null || f.v >= minSpeed;
      if (fast && side <= gate && (!out.length || t - out[out.length - 1].t >= minLap)) {
        out.push({ t, dt: f.t - prev.t });
      }
    }
    prev = { x, y, s, t: f.t };
  }
  return out;
}

// ラップ一覧。各ラップ：{ n, t0, t1, time, vmax, est }
export function computeLaps(fixes, line, opts) {
  const cr = lineCrossings(fixes, line, opts);
  const laps = [];
  for (let i = 1; i < cr.length; i++) {
    const t0 = cr[i - 1].t, t1 = cr[i].t;
    let vmax = 0;
    for (const f of fixes) if (f.t >= t0 && f.t <= t1 && f.v != null && f.v > vmax) vmax = f.v;
    // 目安：両端の通過時刻それぞれ GPS 更新間隔の 2 割
    const est = 0.2 * cr[i - 1].dt + 0.2 * cr[i].dt;
    laps.push({ n: i, t0, t1, time: t1 - t0, vmax, est });
  }
  return laps;
}

// ラップの中の「走った距離 → 経過時間」の表（ベストとの差を同じ地点で比べるため）
export function lapProfile(fixes, t0, t1) {
  const pts = fixes.filter((f) => f.t >= t0 && f.t <= t1);
  // 始まり（ラインを通過した時刻）の位置を、前後の点から補間して先頭に足す。
  // これが無いと、ラインから最初の点までの距離が抜け、ベストとの差がずれる
  const i = fixes.findIndex((f) => f.t >= t0);
  if (i > 0 && fixes[i].t > t0) {
    const a = fixes[i - 1], b = fixes[i];
    const k = (t0 - a.t) / (b.t - a.t);
    pts.unshift({ t: t0, lat: a.lat + (b.lat - a.lat) * k, lon: a.lon + (b.lon - a.lon) * k });
  }
  if (!pts.length) return { d: [0], t: [0] };
  const P = makeProjection(pts[0].lat, pts[0].lon);
  const d = [0], t = [pts[0].t - t0];
  let prev = P.toXY(pts[0].lat, pts[0].lon);
  for (let i = 1; i < pts.length; i++) {
    const p = P.toXY(pts[i].lat, pts[i].lon);
    d.push(d[d.length - 1] + Math.hypot(p[0] - prev[0], p[1] - prev[1]));
    t.push(pts[i].t - t0);
    prev = p;
  }
  return { d, t };
}

// 表 prof で、距離 dist のときの経過時間（直線補間）
export function timeAtDistance(prof, dist) {
  const { d, t } = prof;
  if (dist <= d[0]) return t[0];
  for (let i = 1; i < d.length; i++) {
    if (d[i] >= dist) {
      const k = d[i] > d[i - 1] ? (dist - d[i - 1]) / (d[i] - d[i - 1]) : 0;
      return t[i - 1] + (t[i] - t[i - 1]) * k;
    }
  }
  return null; // ベストラップより長く走っている
}

// ---- 色 ----
// 0〜1 → 青・水・黄・橙・赤（明るさも変わるので色覚によらず区別しやすい）
const RAMP = [
  [0, [59, 130, 246]],
  [0.25, [34, 211, 238]],
  [0.5, [250, 204, 21]],
  [0.75, [249, 115, 22]],
  [1, [239, 68, 68]],
];
export function rampColor(u) {
  if (!Number.isFinite(u)) return '#9aa3ad';
  u = Math.max(0, Math.min(1, u));
  for (let i = 1; i < RAMP.length; i++) {
    if (u <= RAMP[i][0]) {
      const [a, ca] = RAMP[i - 1];
      const [b, cb] = RAMP[i];
      const k = (u - a) / (b - a);
      const c = ca.map((x, j) => Math.round(x + (cb[j] - x) * k));
      return `rgb(${c[0]},${c[1]},${c[2]})`;
    }
  }
  return 'rgb(239,68,68)';
}

// 色分けの範囲：外れ値に引っぱられないよう、5%〜95% の値を使う
export function colorRange(values) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return [0, 1];
  const lo = v[Math.floor(v.length * 0.05)];
  const hi = v[Math.min(v.length - 1, Math.ceil(v.length * 0.95) - 1)];
  return hi > lo ? [lo, hi] : [lo - 1, lo + 1]; // ほぼ一定なら真ん中の色
}

// 履歴の小さな絵用：点を間引く（[x, y, v] の列、x・y は 0〜1）
export function thumbnail(fixes, n = 60) {
  if (fixes.length < 2) return [];
  const P = makeProjection(fixes[0].lat, fixes[0].lon);
  const xy = fixes.map((f) => P.toXY(f.lat, f.lon));
  const xs = xy.map((p) => p[0]), ys = xy.map((p) => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const span = Math.max(maxX - minX, maxY - minY, 1);
  const step = Math.max(1, Math.floor(fixes.length / n));
  const out = [];
  for (let i = 0; i < fixes.length; i += step) {
    out.push([
      +(0.5 + (xy[i][0] - (minX + maxX) / 2) / span).toFixed(3),
      +(0.5 - (xy[i][1] - (minY + maxY) / 2) / span).toFixed(3),
      fixes[i].v != null ? +fixes[i].v.toFixed(1) : null,
    ]);
  }
  return out;
}

// 時刻 t の値を、点列から直線補間で（key：'v' | 'lat' | 'lon' など）
export function interpAt(fixes, t, key) {
  if (!fixes.length) return null;
  if (t <= fixes[0].t) return fixes[0][key];
  for (let i = 1; i < fixes.length; i++) {
    if (fixes[i].t >= t) {
      const a = fixes[i - 1], b = fixes[i];
      if (a[key] == null || b[key] == null) return b[key];
      const k = (t - a.t) / (b.t - a.t);
      return a[key] + (b[key] - a[key]) * k;
    }
  }
  return fixes[fixes.length - 1][key];
}
