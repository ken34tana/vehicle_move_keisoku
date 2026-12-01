// 0-100 km/h・0-400 m の計算（画面に依存しない → 自動テストできる）
//
// 時刻はすべて「1970 年からの秒」（GPS の測位時刻と、加速度センサーの時刻をそろえて使う）。
// 速度は m/s、距離は m。
//
// 考え方
//  1) 停車（速度がほぼ 0）が数秒続いたら「準備OK」。
//  2) 動き出しの時刻 t0 を決める：
//     ・加速度センサー（ゼロ点合わせ済み）があれば、前後 G が立ち上がった時刻（60 回/秒なので細かい）
//     ・無ければ GPS：動き出し直後の 2 回分の速度を直線で延ばして、速度 0 になる時刻
//  3) 速度は GPS の更新の間を「直線で補間」。
//     100 km/h に達した時刻 ＝ 直線と 100 km/h の交点。
//     距離 ＝ その直線の速度を時間で積分（台形）。400 m に達した時刻 ＝ その積分が 400 m になる時刻。

export const KMH = 1 / 3.6;

// t0 から速度 0 で始まる点列を作る（t0 より前・同時の点は捨てる）
function withStart(fixes, t0) {
  const pts = [{ t: t0, v: 0 }];
  for (const f of fixes) if (f.t > t0 + 1e-9) pts.push({ t: f.t, v: Math.max(0, f.v) });
  return pts;
}

// 速度 vTarget（m/s）に初めて達した時刻（直線補間）。達していなければ null
export function speedCrossTime(pts, vTarget) {
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    if (a.v < vTarget && b.v >= vTarget) {
      return { t: a.t + ((vTarget - a.v) / (b.v - a.v)) * (b.t - a.t), dt: b.t - a.t };
    }
  }
  return null;
}

// 区間の中で、速度が直線的に変わるとして距離 r を走る時間 τ
function tauForDistance(va, vb, dt, r) {
  const k = (vb - va) / dt;
  if (Math.abs(k) < 1e-12) return va > 0 ? r / va : Infinity;
  const disc = va * va + 2 * k * r;
  if (disc < 0) return Infinity;
  return (-va + Math.sqrt(disc)) / k;
}

// 距離 dTarget（m）に達した時刻と、そのときの速度。達していなければ null
export function distanceCrossTime(pts, dTarget) {
  let d = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const dt = b.t - a.t;
    const seg = ((a.v + b.v) / 2) * dt;
    if (d + seg >= dTarget) {
      const tau = tauForDistance(a.v, b.v, dt, dTarget - d);
      return { t: a.t + tau, v: a.v + ((b.v - a.v) / dt) * tau, dt };
    }
    d += seg;
  }
  return null;
}

export function totalDistance(pts) {
  let d = 0;
  for (let i = 1; i < pts.length; i++) d += ((pts[i - 1].v + pts[i].v) / 2) * (pts[i].t - pts[i - 1].t);
  return d;
}

// GPS だけで動き出しの時刻を決める：動き出し直後の 2 点を直線で延ばして速度 0 の時刻
// lastStillT：最後に止まっていた GPS の時刻（これより前にはしない）
export function gpsStartTime(moving, lastStillT) {
  const [p1, p2] = moving;
  if (!p1) return null;
  let t0 = lastStillT;
  let method = 'gps-still';
  if (p2 && p2.v > p1.v) {
    const a = (p2.v - p1.v) / (p2.t - p1.t);
    t0 = p1.t - p1.v / a;
    method = 'gps';
  }
  if (lastStillT != null && t0 < lastStillT) t0 = lastStillT;
  if (t0 > p1.t) t0 = p1.t;
  return { t0, method };
}

// 1 回分の結果をまとめる
// run：{ t0, method: 'g' | 'gps' | 'gps-still', fixes: [{t, v, acc}], maxG }
export const SPLITS_KMH = [20, 40, 60, 80, 100, 120, 140];
export function computeRun(run) {
  const pts = withStart(run.fixes, run.t0);
  const used = run.fixes.filter((f) => f.t > run.t0);
  const dts = [];
  for (let i = 1; i < used.length; i++) dts.push(used[i].t - used[i - 1].t);
  const dtAvg = dts.length ? dts.reduce((a, b) => a + b, 0) / dts.length : null;
  const dtMax = dts.length ? Math.max(...dts) : null;
  const accs = used.map((f) => f.acc).filter((a) => Number.isFinite(a));
  const accAvg = accs.length ? accs.reduce((a, b) => a + b, 0) / accs.length : null;
  const accMax = accs.length ? Math.max(...accs) : null;

  const c100 = speedCrossTime(pts, 100 * KMH);
  const c400 = distanceCrossTime(pts, 400);
  const splits = [];
  for (const k of SPLITS_KMH) {
    const c = speedCrossTime(pts, k * KMH);
    if (c) splits.push({ kmh: k, time: c.t - run.t0 });
  }

  // 精度の目安（秒）：動き出しの時刻のずれ＋交点の補間のずれ（GPS の更新間隔の 2 割と見る）
  const firstDt = pts.length > 1 ? pts[1].t - pts[0].t : dtAvg || 1;
  const startErr = run.method === 'g' ? 0.05 : run.method === 'gps' ? 0.25 * firstDt : 0.5 * firstDt;
  const est = (c) => (c ? Math.ceil((startErr + 0.2 * c.dt) * 20) / 20 : null);

  return {
    t0: run.t0,
    method: run.method,
    t100: c100 ? c100.t - run.t0 : null,
    t400: c400 ? c400.t - run.t0 : null,
    v400kmh: c400 ? c400.v / KMH : null,
    est100: est(c100),
    est400: est(c400),
    splits,
    distance: totalDistance(pts),
    vmaxKmh: Math.max(0, ...pts.map((p) => p.v)) / KMH,
    dtAvg,
    dtMax,
    accAvg,
    accMax,
    maxG: run.maxG ?? null,
    nFix: used.length,
  };
}

// ---- 自動スタート・ストップ ----
// 状態：'wait_stop'（止まるのを待つ）→ 'ready'（準備OK）→ 'running'（計測中）→ 'wait_stop' …
// onGps / onAccel が返す出来事：{ type: 'ready' | 'start' | 'finish' | 'abort', ... }
export class LaunchTimer {
  constructor(opts = {}) {
    this.stillKmh = opts.stillKmh ?? 2; // これ未満を「止まっている」
    this.stillSec = opts.stillSec ?? 2; // 止まっている時間がこれだけ続けば準備OK
    this.moveKmh = opts.moveKmh ?? 5; // これ以上で「動き出した」
    this.gTrig = opts.gTrig ?? 0.1; // 前後 G がこれを超えたら動き出しの候補
    this.gQuiet = opts.gQuiet ?? 0.03; // 動き出しの時刻＝これを最後に下回っていた時刻
    this.gHold = opts.gHold ?? 0.1; // gTrig を超えた状態がこれだけ続いたら候補にする（秒）
    this.maxSec = opts.maxSec ?? 60; // 長すぎる計測は打ち切り
    this.gapSec = opts.gapSec ?? 3; // GPS がこれ以上途切れたら打ち切り
    this.liftKmh = opts.liftKmh ?? 15; // 最高速からこれだけ下がったら（アクセルを戻した）終了
    this.reset();
  }
  reset() {
    this.state = 'wait_stop';
    this.stillSince = null;
    this.lastStill = null;
    this.gCand = null;
    this.gAbove = null;
    this.lastQuietT = null;
    this.run = null;
    this.lastFix = null;
  }

  // 前後 G（ゼロ点合わせ済み・NaN 可）
  onAccel(t, lonG) {
    if (!Number.isFinite(lonG)) return null;
    if (this.state === 'ready') {
      if (lonG < this.gQuiet) {
        this.lastQuietT = t;
        this.gAbove = null;
      } else if (lonG > this.gTrig) {
        if (this.gAbove == null) this.gAbove = t;
        if (!this.gCand && t - this.gAbove >= this.gHold && this.lastQuietT != null) {
          this.gCand = { t: this.lastQuietT, at: t };
        }
      }
      // 候補が古くなったら（GPS で動き出しが確かめられない）捨てる
      if (this.gCand && t - this.gCand.at > 3) this.gCand = null;
    } else if (this.state === 'running') {
      if (lonG > this.run.maxG) this.run.maxG = lonG;
    }
    return null;
  }

  // fix：{ t, v（m/s）, acc（m）}
  onGps(fix) {
    const prev = this.lastFix;
    this.lastFix = fix;
    const kmh = fix.v / KMH;
    switch (this.state) {
      case 'wait_stop':
        if (kmh < this.stillKmh) {
          if (this.stillSince == null) this.stillSince = fix.t;
          this.lastStill = fix;
          if (fix.t - this.stillSince >= this.stillSec) {
            this.state = 'ready';
            this.gCand = null;
            this.gAbove = null;
            this.lastQuietT = null;
            return { type: 'ready' };
          }
        } else this.stillSince = null;
        return null;

      case 'ready':
        if (kmh < this.stillKmh) {
          this.lastStill = fix;
          return null;
        }
        if (kmh < this.moveKmh) return null; // じわっと動いている：もう少し待つ
        {
          // 動き出した
          let t0 = null;
          let method = null;
          if (this.gCand && this.gCand.t >= this.lastStill.t - 1 && this.gCand.t <= fix.t) {
            t0 = this.gCand.t;
            method = 'g';
          }
          this.run = { t0, method, fixes: [fix], maxG: 0, lastStillT: this.lastStill.t, vmax: fix.v };
          this.state = 'running';
          return { type: 'start', t0: this.liveT0() };
        }

      case 'running': {
        const r = this.run;
        if (prev && fix.t - prev.t > this.gapSec) return this._end('abort', 'GPS が途切れました');
        r.fixes.push(fix);
        if (fix.v > r.vmax) r.vmax = fix.v;
        if (r.t0 == null && r.fixes.length >= 2) {
          const s = gpsStartTime(r.fixes, r.lastStillT);
          r.t0 = s.t0;
          r.method = s.method;
        }
        if (r.t0 == null) return null;
        const res = computeRun(r);
        if (res.t400 != null) return this._end('finish', null, res);
        if (fix.t - r.t0 > this.maxSec) return this._end(res.t100 != null ? 'finish' : 'abort', '時間切れ', res);
        if (fix.v < r.vmax - this.liftKmh * KMH) {
          return this._end(res.t100 != null ? 'finish' : 'abort', 'アクセルを戻したので終了', res);
        }
        return null;
      }
    }
    return null;
  }

  // 計測中の動き出し時刻（GPS 方式で未確定なら、仮に最後に止まっていた時刻）
  liveT0() {
    if (!this.run) return null;
    return this.run.t0 ?? this.run.lastStillT;
  }

  _end(type, reason, res) {
    const r = this.run;
    const result = res || (r && r.t0 != null ? computeRun(r) : null);
    const ev = { type, reason, result, fixes: r ? r.fixes : [] };
    this.state = 'wait_stop';
    this.stillSince = null;
    this.run = null;
    return ev;
  }
}
