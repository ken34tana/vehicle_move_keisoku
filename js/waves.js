// 波形：車速（上）と前後 G・横 G（下）を時間でならべて描く。指でなぞるとその時刻を知らせる。

const COL = { speed: '#0369a1', lon: '#c2410c', lat: '#4f46e5', grid: '#e6e9ed', axis: '#cfd5db', text: '#5b6470' };

export class WaveChart {
  // el：キャンバスを入れる箱、onCursor(t)：なぞった時刻（秒）
  constructor(el, onCursor) {
    this.el = el;
    this.onCursor = onCursor;
    el.classList.add('waves');
    el.innerHTML = '<canvas></canvas>';
    this.cv = el.querySelector('canvas');
    this.data = null;
    this.cursorT = null;
    const pick = (e) => {
      if (!this.data) return;
      const r = this.cv.getBoundingClientRect();
      const x = Math.max(this.padL, Math.min(r.width - this.padR, e.clientX - r.left));
      const [t0, t1] = this.data.range;
      this.cursorT = t0 + ((x - this.padL) / (r.width - this.padL - this.padR)) * (t1 - t0);
      this.draw();
      this.onCursor(this.cursorT);
    };
    this.cv.addEventListener('pointerdown', (e) => {
      this.cv.setPointerCapture(e.pointerId);
      pick(e);
    });
    this.cv.addEventListener('pointermove', (e) => {
      if (e.buttons || e.pointerType === 'touch') pick(e);
    });
    this.padL = 34;
    this.padR = 10;
    if ('ResizeObserver' in window) new ResizeObserver(() => this.draw()).observe(el);
  }

  // fixes：[{t, v}]、g：{ t: [], lon: [], lat: [] } または null、range：[t0, t1]
  setData(fixes, g, range) {
    this.data = { fixes, g, range };
    this.cursorT = null;
    this.draw();
  }

  setCursor(t) {
    this.cursorT = t;
    this.draw();
  }

  draw() {
    if (!this.data) return;
    const { fixes, g, range } = this.data;
    const [t0, t1] = range;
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
    c.strokeStyle = COL.speed;
    c.lineWidth = 2;
    c.beginPath();
    inRange.forEach((f, i) => (i ? c.lineTo(X(f.t), Y1(f.v * 3.6)) : c.moveTo(X(f.t), Y1(f.v * 3.6))));
    c.stroke();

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
      const step = Math.max(1, Math.floor((i1 - i0) / (pw * 2)));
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
    }

    // ---- 時間の目盛り ----
    const span = t1 - t0;
    const tick = span > 600 ? 120 : span > 240 ? 60 : span > 100 ? 20 : span > 40 ? 10 : 5;
    c.fillStyle = COL.text;
    for (let rel = 0; rel <= span + 1e-9; rel += tick) {
      const x = X(t0 + rel);
      c.fillText(fmtClock(rel), Math.min(W - 34, Math.max(this.padL, x - 10)), H - 6);
    }

    // ---- なぞった位置 ----
    if (this.cursorT != null) {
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
