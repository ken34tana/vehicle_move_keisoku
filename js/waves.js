// 波形：車速（上）と前後 G・横 G（下）を時間でならべて描く。
//  ・指 1 本でなぞる → その時刻の値（と地図の位置）を知らせる
//  ・指 2 本でピンチ → 横軸（時間）を拡大・縮小、2 本のままずらすと時間方向に移動
//  ・「全体表示」で元に戻す

const COL = { speed: '#0369a1', lon: '#c2410c', lat: '#4f46e5', grid: '#e6e9ed', axis: '#cfd5db', text: '#5b6470' };
const MIN_SPAN = 1; // これ以上は拡大しない（秒）

export class WaveChart {
  // el：キャンバスを入れる箱、onCursor(t)：なぞった時刻（秒）
  constructor(el, onCursor) {
    this.el = el;
    this.onCursor = onCursor;
    el.classList.add('waves');
    el.innerHTML =
      '<div class="wv-tools"><span class="wv-span n"></span>' +
      '<button type="button" data-z="out" aria-label="時間を縮小">−</button>' +
      '<button type="button" data-z="in" aria-label="時間を拡大">＋</button>' +
      '<button type="button" data-z="all">全体表示</button></div><canvas></canvas>';
    this.cv = el.querySelector('canvas');
    this.spanEl = el.querySelector('.wv-span');
    this.data = null;
    this.view = null; // いま見えている時間の範囲 [v0, v1]
    this.cursorT = null;
    this.padL = 34;
    this.padR = 10;
    el.querySelector('[data-z="in"]').addEventListener('click', () => this.zoomAt(0.5, null));
    el.querySelector('[data-z="out"]').addEventListener('click', () => this.zoomAt(2, null));
    el.querySelector('[data-z="all"]').addEventListener('click', () => this.resetView());

    const xOf = (e) => e.clientX - this.cv.getBoundingClientRect().left;
    const pw = () => (this.cv.getBoundingClientRect().width || 340) - this.padL - this.padR;
    const tAt = (x) => this.view[0] + ((x - this.padL) / pw()) * (this.view[1] - this.view[0]);
    const pick = (x) => {
      const r = this.cv.getBoundingClientRect();
      x = Math.max(this.padL, Math.min(r.width - this.padR, x));
      this.cursorT = tAt(x);
      this.draw();
      this.onCursor(this.cursorT);
    };
    const ptrs = new Map();
    let pinch = null;
    let pinched = false; // ピンチの後、指が全部はなれるまではなぞらない
    this.cv.addEventListener('pointerdown', (e) => {
      if (!this.data) return;
      try {
        this.cv.setPointerCapture(e.pointerId);
      } catch (_) {
        /* 取れなくても動く */
      }
      ptrs.set(e.pointerId, xOf(e));
      if (ptrs.size >= 2) {
        const [a, b] = [...ptrs.values()];
        pinch = { view: [...this.view], d: Math.max(30, Math.abs(a - b)), t: tAt((a + b) / 2) };
        pinched = true;
      } else if (!pinched) pick(xOf(e));
    });
    this.cv.addEventListener('pointermove', (e) => {
      if (!ptrs.has(e.pointerId)) {
        if (e.buttons && this.data) pick(xOf(e)); // マウス
        return;
      }
      ptrs.set(e.pointerId, xOf(e));
      if (pinch && ptrs.size >= 2) {
        const [a, b] = [...ptrs.values()];
        const d = Math.max(30, Math.abs(a - b));
        const full = this.data.range;
        let span = ((pinch.view[1] - pinch.view[0]) * pinch.d) / d;
        span = Math.max(Math.min(MIN_SPAN, full[1] - full[0]), Math.min(full[1] - full[0], span));
        // ピンチを始めたときに指の間にあった時刻が、いまの指の間に来るように
        const v0 = pinch.t - (((a + b) / 2 - this.padL) / pw()) * span;
        this.setView(v0, v0 + span);
      } else if (!pinched) pick(xOf(e));
    });
    const end = (e) => {
      ptrs.delete(e.pointerId);
      if (ptrs.size < 2) pinch = null;
      if (!ptrs.size) pinched = false;
    };
    this.cv.addEventListener('pointerup', end);
    this.cv.addEventListener('pointercancel', end);
    // パソコンではホイールで拡大・縮小（マウスの位置を中心に）
    this.cv.addEventListener(
      'wheel',
      (e) => {
        if (!this.data) return;
        e.preventDefault();
        this.zoomAt(Math.exp(e.deltaY / 300), tAt(xOf(e)));
      },
      { passive: false },
    );
    this.cv.addEventListener('gesturestart', (e) => e.preventDefault());
    if ('ResizeObserver' in window) new ResizeObserver(() => this.draw()).observe(el);
  }

  // fixes：[{t, v}]、g：{ t: [], lon: [], lat: [] } または null、range：[t0, t1]（全体）
  setData(fixes, g, range) {
    this.data = { fixes, g, range };
    this.view = [...range];
    this.cursorT = null;
    this.draw();
  }

  setCursor(t) {
    this.cursorT = t;
    this.draw();
  }

  resetView() {
    if (!this.data) return;
    this.view = [...this.data.range];
    this.draw();
  }

  // 見える範囲を k 倍に（k < 1 で拡大）。center の時刻を動かさない（null なら真ん中）
  zoomAt(k, center) {
    if (!this.data) return;
    const [v0, v1] = this.view;
    const c = center ?? (v0 + v1) / 2;
    const full = this.data.range;
    const span = Math.max(Math.min(MIN_SPAN, full[1] - full[0]), Math.min(full[1] - full[0], (v1 - v0) * k));
    const f = (c - v0) / (v1 - v0 || 1);
    this.setView(c - f * span, c - f * span + span);
  }

  // 全体の範囲からはみ出さないように
  setView(a, b) {
    const [f0, f1] = this.data.range;
    const span = b - a;
    if (a < f0) [a, b] = [f0, f0 + span];
    if (b > f1) [a, b] = [f1 - span, f1];
    this.view = [Math.max(f0, a), Math.min(f1, b)];
    this.draw();
  }

  draw() {
    if (!this.data) return;
    const { fixes, g, range } = this.data;
    const [t0, t1] = this.view;
    const full = range[1] - range[0];
    const zoomed = t1 - t0 < full * 0.999;
    this.spanEl.textContent = zoomed
      ? `${fmtClock(t0 - range[0])}〜${fmtClock(t1 - range[0])}（${(t1 - t0).toFixed(1)} 秒）`
      : `全体 ${fmtClock(full)}`;
    const W = this.el.clientWidth || 340;
    const hasG = g && g.t.length > 1;
    const H1 = 140, H2 = hasG ? 150 : 0, gap = hasG ? 26 : 0, top = 8, bottom = 22;
    const H = top + H1 + gap + H2 + bottom;
    const dpr = window.devicePixelRatio || 1;
    this.cv.width = W * dpr;
    this.cv.height = H * dpr;
    this.cv.style.width = W + 'px';
    this.cv.style.height = H + 'px';
    const c = this.cv.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, W, H);
    c.font = '11px -apple-system, sans-serif';
    const pw = W - this.padL - this.padR;
    const X = (t) => this.padL + ((t - t0) / (t1 - t0 || 1)) * pw;
    // 線は描く場所の内側だけ（拡大したとき、はみ出た部分を切る）
    const clip = (y, h) => {
      c.save();
      c.beginPath();
      c.rect(this.padL, y, pw, h);
      c.clip();
    };

    // ---- 車速 ----
    const inRange = fixes.filter((f) => f.t >= t0 && f.t <= t1 && f.v != null);
    let vmax = Math.max(20, ...inRange.map((f) => f.v * 3.6));
    vmax = Math.ceil(vmax / 20) * 20;
    const Y1 = (kmh) => top + H1 - (kmh / vmax) * H1;
    c.strokeStyle = COL.grid;
    c.fillStyle = COL.text;
    c.lineWidth = 1;
    for (let v = 0; v <= vmax; v += vmax > 100 ? 40 : 20) {
      c.beginPath();
      c.moveTo(this.padL, Y1(v));
      c.lineTo(W - this.padR, Y1(v));
      c.stroke();
      c.fillText(String(v), 4, Y1(v) + 4);
    }
    // 範囲の外側の 1 点ずつも使って、端まで線をつなぐ
    let j0 = fixes.findIndex((f) => f.t >= t0);
    if (j0 < 0) j0 = fixes.length;
    let j1 = j0;
    while (j1 < fixes.length && fixes[j1].t <= t1) j1++;
    const seg = fixes.slice(Math.max(0, j0 - 1), Math.min(fixes.length, j1 + 1)).filter((f) => f.v != null);
    clip(top, H1);
    c.strokeStyle = COL.speed;
    c.lineWidth = 2;
    c.beginPath();
    seg.forEach((f, i) => (i ? c.lineTo(X(f.t), Y1(f.v * 3.6)) : c.moveTo(X(f.t), Y1(f.v * 3.6))));
    c.stroke();
    // 拡大して点がまばらなときは、GPS の点も描く
    if (seg.length && seg.length < pw / 8) {
      c.fillStyle = COL.speed;
      for (const f of seg) {
        c.beginPath();
        c.arc(X(f.t), Y1(f.v * 3.6), 2.5, 0, Math.PI * 2);
        c.fill();
      }
    }
    c.restore();

    // ---- G ----
    if (hasG) {
      const yTop = top + H1 + gap;
      const gmax = 1.2;
      const Y2 = (v) => yTop + H2 / 2 - (Math.max(-gmax, Math.min(gmax, v)) / gmax) * (H2 / 2);
      c.lineWidth = 1;
      for (const v of [-1, -0.5, 0, 0.5, 1]) {
        c.strokeStyle = v === 0 ? COL.axis : COL.grid;
        c.beginPath();
        c.moveTo(this.padL, Y2(v));
        c.lineTo(W - this.padR, Y2(v));
        c.stroke();
        if (v !== 0.5 && v !== -0.5) c.fillText((v > 0 ? '+' : '') + v.toFixed(1), 2, Y2(v) + 4);
      }
      // 画面の 1 画素あたりの点が多すぎないよう間引く
      let i0 = 0;
      while (i0 < g.t.length && g.t[i0] < t0) i0++;
      let i1 = i0;
      while (i1 < g.t.length && g.t[i1] <= t1) i1++;
      i0 = Math.max(0, i0 - 1);
      i1 = Math.min(g.t.length, i1 + 1);
      const step = Math.max(1, Math.floor((i1 - i0) / (pw * 2)));
      clip(yTop, H2);
      for (const [key, col] of [['lat', COL.lat], ['lon', COL.lon]]) {
        c.strokeStyle = col;
        c.lineWidth = 1.6;
        c.beginPath();
        let started = false;
        for (let i = i0; i < i1; i += step) {
          const v = g[key][i];
          if (!Number.isFinite(v)) continue;
          if (!started) {
            c.moveTo(X(g.t[i]), Y2(v));
            started = true;
          } else c.lineTo(X(g.t[i]), Y2(v));
        }
        c.stroke();
      }
      c.restore();
    }

    // ---- 時間の目盛り（記録の始まりからの時間）----
    const span = t1 - t0;
    const tick = [0.5, 1, 2, 5, 10, 20, 60, 120, 300].find((k) => span / k <= 6) || 600;
    const r0 = range[0];
    c.fillStyle = COL.text;
    c.strokeStyle = COL.grid;
    for (let rel = Math.ceil((t0 - r0) / tick - 1e-9) * tick; r0 + rel <= t1 + 1e-9; rel += tick) {
      const x = X(r0 + rel);
      c.beginPath();
      c.moveTo(x, H - bottom);
      c.lineTo(x, H - bottom + 4);
      c.stroke();
      const lbl = tick < 1 ? fmtClock(rel) + '.' + Math.round((rel % 1) * 10) : fmtClock(rel);
      c.fillText(lbl, Math.min(W - 40, Math.max(this.padL, x - 12)), H - 6);
    }

    // ---- なぞった位置 ----
    if (this.cursorT != null && this.cursorT >= t0 && this.cursorT <= t1) {
      const x = X(this.cursorT);
      c.strokeStyle = '#111418';
      c.lineWidth = 1.5;
      c.beginPath();
      c.moveTo(x, top);
      c.lineTo(x, H - bottom);
      c.stroke();
    }
  }
}

export function fmtClock(s) {
  s = Math.max(0, s);
  const m = Math.floor(s / 60);
  const ss = Math.floor(s % 60);
  return `${m}:${String(ss).padStart(2, '0')}`;
}
