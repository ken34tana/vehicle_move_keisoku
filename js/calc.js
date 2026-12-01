// 計算だけを集めたファイル（画面やセンサーに依存しない → 自動テストできる）
//
// 座標の決め（ISO 8855）：車両 x=前、y=左、z=上。
// スマホ（端末）座標：x=画面の右、y=画面の上、z=画面から手前（W3C の決め）。
//
// センサー値 r（accelerationIncludingGravity, m/s²）と車の加速度 a の関係：
//   W3C の決め（標準）： r =  (a + g·up)   … 静止時は「上向き」に 9.8
//   符号が逆の端末   ： r = -(a + g·up)
// まとめて r = s·(a + g·up)、s = +1 または -1。
// 静止時の平均 g0 = s·g·up なので、 a = s·(r − g0)、 up = s·g0/|g0|。

export const G = 9.80665; // 標準重力 m/s²

// ---- ベクトルの小道具 ----
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const norm = (a) => Math.hypot(a[0], a[1], a[2]);
export const normalize = (a) => {
  const n = norm(a);
  return n > 0 ? scale(a, 1 / n) : [0, 0, 0];
};

// ---- 取り付け向き（前方向の決め方その 1） ----
// fwd：端末座標で見た「車の前」のおおよその向き。重力に垂直な面へ投影して使うので、
// スマホが前後に傾いていても、画面の中で回っていても（縦・横置き）よい。
export const MOUNT_PRESETS = {
  screen_to_driver: { label: '画面が運転席向き（縦置き・横置きどちらも）', fwd: [0, 0, -1] },
  flat_top_front: { label: '平置き（画面が上）・スマホの上端が前', fwd: [0, 1, 0] },
  flat_top_right: { label: '平置き（画面が上）・スマホの上端が右', fwd: [-1, 0, 0] },
  flat_top_left: { label: '平置き（画面が上）・スマホの上端が左', fwd: [1, 0, 0] },
};

// ---- 静止しているかの判定と平均 ----
// samples: [[x,y,z], ...]。戻り値：平均ベクトル、大きさのばらつき（G 単位）など
export function stationaryStats(samples) {
  const n = samples.length;
  if (n === 0) return null;
  let m = [0, 0, 0];
  for (const s of samples) m = add(m, s);
  m = scale(m, 1 / n);
  let maxDev = 0;
  let sq = 0;
  for (const s of samples) {
    const d = norm(sub(s, m));
    sq += d * d;
    if (d > maxDev) maxDev = d;
  }
  return {
    mean: m,
    magG: norm(m) / G, // 重力の大きさ（1.0 付近のはず）
    stdG: Math.sqrt(sq / n) / G, // ばらつき（G）
    maxDevG: maxDev / G,
    n,
  };
}

// ---- 符号（s）の判定 ----
// DeviceOrientation の beta, gamma（度）から、W3C の決めどおりなら静止時に
// センサーが示すはずの「上」の向き（端末座標）を求める。
export function upFromOrientation(betaDeg, gammaDeg) {
  const b = (betaDeg * Math.PI) / 180;
  const c = (gammaDeg * Math.PI) / 180;
  return [-Math.sin(c) * Math.cos(b), Math.sin(b), Math.cos(c) * Math.cos(b)];
}

// g0（静止時の平均）と傾きセンサーの値を比べて s を決める。
// 戻り値：+1 / -1、判断できないときは 0
export function detectSign(g0, betaDeg, gammaDeg) {
  if (betaDeg == null || gammaDeg == null) return 0;
  const d = dot(normalize(g0), upFromOrientation(betaDeg, gammaDeg));
  if (d > 0.5) return 1;
  if (d < -0.5) return -1;
  return 0;
}

// ---- 車両座標系を作る ----
// g0：静止時の平均、sign：s、fwdDev：前のおおよその向き（端末座標）
// 戻り値 frame：{ g0, sign, up, fwd, left }（すべて端末座標の単位ベクトル）
export function buildFrame(g0, sign, fwdDev) {
  const up = scale(normalize(g0), sign);
  const frame = { g0: [...g0], sign, up, fwd: null, left: null };
  if (fwdDev) setForward(frame, fwdDev);
  return frame;
}

// 前方向を与える（重力に垂直な面へ投影）。スマホの軸が上下とほぼ同じ向きだと決められない
export function setForward(frame, fwdDev) {
  const f = sub(fwdDev, scale(frame.up, dot(fwdDev, frame.up)));
  if (norm(f) < 0.2 * norm(fwdDev)) {
    throw new Error('取り付け向きと実際の傾きが合いません（選んだ「前」の向きがほぼ真上か真下です）');
  }
  frame.fwd = normalize(f);
  frame.left = cross(frame.up, frame.fwd); // z × x = y（左）
  return frame;
}

// センサー値 r（m/s²）→ 車の加速度（G）。{ lon: 前後, lat: 横（左＋）, vert: 上下 }
export function toVehicleG(frame, r) {
  const a = scale(sub(r, frame.g0), frame.sign);
  const vert = dot(a, frame.up) / G;
  if (!frame.fwd) return { lon: NaN, lat: NaN, vert };
  return { lon: dot(a, frame.fwd) / G, lat: dot(a, frame.left) / G, vert };
}

// 水平面の加速度ベクトル（端末座標、m/s²）
export function horizontalAccel(frame, r) {
  const a = scale(sub(r, frame.g0), frame.sign);
  return sub(a, scale(frame.up, dot(a, frame.up)));
}

// ---- 前方向の自動学習（前方向の決め方その 2） ----
// ゼロ点合わせ（停車中）の後、最初に「止まった状態から真っすぐ加速」したときの
// 水平方向の加速度の向きを「前」とする。止まっている車はブレーキでは動き出さないので、
// 最初のはっきりした水平加速度は前向きの加速、という考え方。
export class ForwardLearner {
  constructor(frame, opts = {}) {
    this.frame = frame;
    this.thrG = opts.thrG ?? 0.08; // これ以上の水平加速度が
    this.needS = opts.needS ?? 1.0; // これだけ続いたら決める
    this.minR = opts.minR ?? 0.97; // 向きのそろい具合（1 で完全にそろう）
    this.tau = opts.tau ?? 0.15; // ならし
    this.reset();
  }
  reset() {
    this.lp = null;
    this.lastT = null;
    this.sum = [0, 0, 0];
    this.sumUnit = [0, 0, 0];
    this.n = 0;
    this.dur = 0;
    this.result = null;
  }
  // t：秒、r：センサー値。決まったら前方向ベクトルを返す（以後も同じ値）
  push(t, r) {
    if (this.result) return this.result;
    const h = horizontalAccel(this.frame, r);
    const dt = this.lastT == null ? 0 : Math.max(0, t - this.lastT);
    this.lastT = t;
    if (!this.lp) this.lp = h;
    else {
      const k = 1 - Math.exp(-dt / this.tau);
      this.lp = add(this.lp, scale(sub(h, this.lp), k));
    }
    if (norm(this.lp) / G < this.thrG) {
      this.sum = [0, 0, 0];
      this.sumUnit = [0, 0, 0];
      this.n = 0;
      this.dur = 0;
      return null;
    }
    this.sum = add(this.sum, this.lp);
    this.sumUnit = add(this.sumUnit, normalize(this.lp));
    this.n++;
    this.dur += dt;
    const R = norm(this.sumUnit) / this.n;
    if (R < this.minR) {
      // 向きがばらばら（曲がりながら等）→ やり直し
      this.sum = [0, 0, 0];
      this.sumUnit = [0, 0, 0];
      this.n = 0;
      this.dur = 0;
      return null;
    }
    if (this.dur >= this.needS) {
      this.result = normalize(this.sum);
      return this.result;
    }
    return null;
  }
}

// ---- 1 次ローパスフィルタ（時定数 tau 秒、サンプル間隔が変わっても正しく動く） ----
export class LowPass {
  constructor(tau) {
    this.tau = tau;
    this.y = null;
  }
  reset() {
    this.y = null;
  }
  step(x, dt) {
    if (this.y == null || !Number.isFinite(this.y)) {
      this.y = x;
      return x;
    }
    if (!(this.tau > 0)) {
      this.y = x;
      return x;
    }
    const k = 1 - Math.exp(-Math.max(0, dt) / this.tau);
    this.y += (x - this.y) * k;
    return this.y;
  }
}

// 設定の「なめらかさ」→ 時定数（秒）
export const SMOOTHING = {
  off: { label: 'なし', tau: 0 },
  weak: { label: '弱（0.05 秒）', tau: 0.05 },
  mid: { label: '中（0.15 秒）', tau: 0.15 },
  strong: { label: '強（0.4 秒）', tau: 0.4 },
};

// ---- ピーク保持 ----
export class PeakHold {
  constructor() {
    this.reset();
  }
  reset() {
    this.accel = 0; // 前後 G の最大（加速）
    this.brake = 0; // 前後 G の最小（ブレーキ、負の値）
    this.left = 0; // 横 G の最大（左）
    this.right = 0; // 横 G の最小（右、負の値）
    this.combined = 0; // 合成 G の最大
  }
  update(lon, lat) {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
    if (lon > this.accel) this.accel = lon;
    if (lon < this.brake) this.brake = lon;
    if (lat > this.left) this.left = lat;
    if (lat < this.right) this.right = lat;
    const c = Math.hypot(lon, lat);
    if (c > this.combined) this.combined = c;
  }
  toJSON() {
    return { accel: this.accel, brake: this.brake, left: this.left, right: this.right, combined: this.combined };
  }
}

// ---- GPS ----
// 2 点間の距離（m）。地球を球とみなす（数百 m の範囲なら十分）
export function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371008.8;
  const toR = Math.PI / 180;
  const dLat = (lat2 - lat1) * toR;
  const dLon = (lon2 - lon1) * toR;
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toR) * Math.cos(lat2 * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

// GPS の 1 回分 → 速度（m/s）。coords.speed が無ければ前回の位置との差から計算
// fix: { t: 秒, lat, lon, speed（m/s または null）, acc }
// 戻り値：{ v: m/s または null, src: 'gps' | 'calc' | null }
export function gpsSpeed(prev, fix) {
  if (fix.speed != null && Number.isFinite(fix.speed) && fix.speed >= 0) {
    return { v: fix.speed, src: 'gps' };
  }
  if (prev && Number.isFinite(prev.lat)) {
    const dt = fix.t - prev.t;
    if (dt > 0.05 && dt < 10) {
      return { v: haversine(prev.lat, prev.lon, fix.lat, fix.lon) / dt, src: 'calc' };
    }
  }
  return { v: null, src: null };
}

// ---- 表示用の小道具 ----
// 横 G を「左旋回 0.35」「右旋回 0.35」に（左向きの加速度＝左旋回）
export function latLabel(lat, digits = 2) {
  if (!Number.isFinite(lat)) return { dir: '', val: '--' };
  const v = Math.abs(lat).toFixed(digits);
  if (Number(v) === 0) return { dir: '', val: v };
  return { dir: lat > 0 ? '左旋回' : '右旋回', val: v };
}

export function lonLabel(lon, digits = 2) {
  if (!Number.isFinite(lon)) return '--';
  const v = lon.toFixed(digits);
  if (Number(v) === 0) return Math.abs(lon).toFixed(digits);
  return lon > 0 ? '+' + v : v;
}

// スマホの取り付け角（表示用）：端末の画面が鉛直から何度傾いているか
export function mountTiltDeg(frame) {
  // 端末 z 軸と水平面のなす角（画面が真っすぐ立っていれば 0°、平置きで 90°）
  return (Math.asin(Math.max(-1, Math.min(1, Math.abs(frame.up[2])))) * 180) / Math.PI;
}
