// 地図：OpenStreetMap の地図の絵（タイル）を並べ、その上に走行の軌跡を色分けして描く。
// ライブラリは使わず、ここで全部やる。
//
// 外部通信について：地図の絵を tile.openstreetmap.org から取ってくる。
// サーバーに伝わるのは「どの範囲の絵がほしいか」（拡大率と絵の番号）だけで、計測データは送らない。
// 電波が無いときは絵が出ず、軌跡だけを描く。

const TILE = 256;
const MAX_Z = 19;
const MIN_Z = 2;
const TILE_URL = (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;

// 緯度経度 → 拡大率 0 の世界座標（0〜256）
function world0(lat, lon) {
  const s = Math.sin((lat * Math.PI) / 180);
  return [((lon + 180) / 360) * TILE, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILE];
}

export class TrackMap {
  // el：地図を入れる箱（大きさは CSS で決める）
  constructor(el) {
    this.el = el;
    el.classList.add('tmap');
    el.innerHTML =
      '<div class="tmap-tiles"></div><canvas class="tmap-cv"></canvas>' +
      '<div class="tmap-zoom"><button type="button" aria-label="拡大">＋</button><button type="button" aria-label="縮小">−</button><button type="button" aria-label="全体を表示">全体</button></div>' +
      '<a class="tmap-attr" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>';
    this.tilesEl = el.querySelector('.tmap-tiles');
    this.cv = el.querySelector('.tmap-cv');
    this.imgs = new Map();
    this.pts = []; // [{w: [x0,y0] 世界座標, color}]
    this.line = null;
    this.cursor = null;
    this.z = 15; // 拡大率（小数もとる：ピンチで連続的に変わる）
    this.c = [0, 0]; // 画面の中心（拡大率 0 の世界座標）
    const [bIn, bOut, bFit] = el.querySelectorAll('.tmap-zoom button');
    bIn.addEventListener('click', () => this.zoomBy(1));
    bOut.addEventListener('click', () => this.zoomBy(-1));
    bFit.addEventListener('click', () => this.fit());
    // 指 1 本でずらす、2 本でピンチ（拡大・縮小しながらずらす）
    const ptrs = new Map();
    let g0 = null; // 動かし始めの状態
    const local = (e) => {
      const r = el.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    const begin = () => {
      const ps = [...ptrs.values()];
      const k = 2 ** this.z;
      const [W, H] = this.size();
      const m = ps.length >= 2 ? [(ps[0][0] + ps[1][0]) / 2, (ps[0][1] + ps[1][1]) / 2] : ps[0];
      g0 = {
        n: ps.length,
        z: this.z,
        dist: ps.length >= 2 ? Math.max(10, Math.hypot(ps[0][0] - ps[1][0], ps[0][1] - ps[1][1])) : 0,
        // 指の下にある地点（世界座標）
        w: [this.c[0] + (m[0] - W / 2) / k, this.c[1] + (m[1] - H / 2) / k],
      };
    };
    el.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.tmap-zoom, .tmap-attr')) return;
      try {
        el.setPointerCapture(e.pointerId);
      } catch (_) {
        /* 取れなくても動く */
      }
      ptrs.set(e.pointerId, local(e));
      begin();
    });
    el.addEventListener('pointermove', (e) => {
      if (!ptrs.has(e.pointerId) || !g0) return;
      ptrs.set(e.pointerId, local(e));
      const ps = [...ptrs.values()];
      const [W, H] = this.size();
      let m = ps[0];
      if (ps.length >= 2 && g0.n >= 2) {
        const d = Math.max(10, Math.hypot(ps[0][0] - ps[1][0], ps[0][1] - ps[1][1]));
        this.z = Math.max(MIN_Z, Math.min(MAX_Z, g0.z + Math.log2(d / g0.dist)));
        m = [(ps[0][0] + ps[1][0]) / 2, (ps[0][1] + ps[1][1]) / 2];
      }
      // 動かし始めに指の下にあった地点が、いまの指の下に来るように
      const k = 2 ** this.z;
      this.c = [g0.w[0] - (m[0] - W / 2) / k, g0.w[1] - (m[1] - H / 2) / k];
      this.render();
    });
    const end = (e) => {
      ptrs.delete(e.pointerId);
      if (ptrs.size) begin();
      else g0 = null;
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    // パソコンではホイールで拡大・縮小（マウスの位置を中心に）
    el.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.zoomAt(-e.deltaY / 300, local(e));
      },
      { passive: false },
    );
    // iPhone の Safari が画面全体を拡大しないように
    el.addEventListener('gesturestart', (e) => e.preventDefault());
    if ('ResizeObserver' in window) new ResizeObserver(() => this.render()).observe(el);
  }

  // fixes：[{lat, lon}]、colors：点ごとの色（その点から次の点までの線の色）
  setTrack(fixes, colors) {
    this.pts = fixes.map((f, i) => ({ w: world0(f.lat, f.lon), color: colors[i] }));
    this.fit();
  }

  setColors(colors) {
    this.pts.forEach((p, i) => (p.color = colors[i]));
    this.render();
  }

  // line：{ lat, lon, dx, dy } コントロールライン
  setLine(line) {
    this.line = line && line.lat != null ? { ...line, w: world0(line.lat, line.lon) } : null;
    this.render();
  }

  setCursor(lat, lon) {
    this.cursor = lat == null ? null : world0(lat, lon);
    this.render();
  }

  size() {
    return [this.el.clientWidth || 300, this.el.clientHeight || 200];
  }

  // 軌跡全体が入るように
  fit() {
    if (!this.pts.length || !this.el.clientWidth) return;
    const xs = this.pts.map((p) => p.w[0]), ys = this.pts.map((p) => p.w[1]);
    const [W, H] = this.size();
    const pad = 28;
    const spanX = Math.max(...xs) - Math.min(...xs), spanY = Math.max(...ys) - Math.min(...ys);
    const zx = spanX > 0 ? Math.log2((W - 2 * pad) / spanX) : MAX_Z;
    const zy = spanY > 0 ? Math.log2((H - 2 * pad) / spanY) : MAX_Z;
    this.z = Math.max(MIN_Z, Math.min(17, zx, zy));
    this.c = [(Math.max(...xs) + Math.min(...xs)) / 2, (Math.max(...ys) + Math.min(...ys)) / 2];
    this.render();
  }

  zoomBy(dz) {
    const [W, H] = this.size();
    this.zoomAt(dz, [W / 2, H / 2]);
  }

  // 画面上の点 p（px）を動かさずに拡大率を dz 変える
  zoomAt(dz, p) {
    const [W, H] = this.size();
    const k0 = 2 ** this.z;
    const w = [this.c[0] + (p[0] - W / 2) / k0, this.c[1] + (p[1] - H / 2) / k0];
    this.z = Math.max(MIN_Z, Math.min(MAX_Z, this.z + dz));
    const k = 2 ** this.z;
    this.c = [w[0] - (p[0] - W / 2) / k, w[1] - (p[1] - H / 2) / k];
    this.render();
  }

  render() {
    // 軌跡が無いとき・画面に出ていないときは描かない（無駄な地図の絵を取りに行かない）
    if (!this.pts.length || !this.el.clientWidth) return;
    const [W, H] = this.size();
    const k = 2 ** this.z; // 世界座標 1 あたりの画素
    const ox = this.c[0] - W / 2 / k, oy = this.c[1] - H / 2 / k; // 画面の左上（世界座標）
    // ---- タイル：拡大率に近い整数の段の絵を、少し拡大・縮小して並べる ----
    const tz = Math.max(0, Math.min(MAX_Z, Math.round(this.z)));
    const n = 2 ** tz;
    const tw = TILE / n; // タイル 1 枚の幅（世界座標）
    const tpx = tw * k; // タイル 1 枚の幅（画素）
    const want = new Set();
    for (let ty = Math.floor(oy / tw); ty <= Math.floor((oy + H / k) / tw); ty++) {
      if (ty < 0 || ty >= n) continue;
      for (let tx = Math.floor(ox / tw); tx <= Math.floor((ox + W / k) / tw); tx++) {
        const wx = ((tx % n) + n) % n;
        const key = `${tz}/${tx}/${ty}`;
        want.add(key);
        let img = this.imgs.get(key);
        if (!img) {
          img = new Image();
          img.alt = '';
          img.draggable = false;
          img.className = 'tmap-tile';
          img.onerror = () => (img.style.visibility = 'hidden');
          img.src = TILE_URL(tz, wx, ty);
          this.imgs.set(key, img);
          this.tilesEl.appendChild(img);
        }
        // 継ぎ目が見えないよう、少しだけ大きく
        img.style.width = img.style.height = `${tpx + 0.5}px`;
        img.style.transform = `translate(${(tx * tw - ox) * k}px, ${(ty * tw - oy) * k}px)`;
      }
    }
    for (const [key, img] of this.imgs) {
      if (!want.has(key)) {
        img.remove();
        this.imgs.delete(key);
      }
    }
    // ---- 軌跡 ----
    const dpr = window.devicePixelRatio || 1;
    if (this.cv.width !== Math.round(W * dpr) || this.cv.height !== Math.round(H * dpr)) {
      this.cv.width = Math.round(W * dpr);
      this.cv.height = Math.round(H * dpr);
      this.cv.style.width = W + 'px';
      this.cv.style.height = H + 'px';
    }
    const g = this.cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const S = (w) => [(w[0] - ox) * k, (w[1] - oy) * k];
    g.lineCap = 'round';
    g.lineJoin = 'round';
    // 縁取り（地図の上で見やすく）
    g.strokeStyle = 'rgba(255,255,255,0.9)';
    g.lineWidth = 8;
    g.beginPath();
    this.pts.forEach((p, i) => {
      const [x, y] = S(p.w);
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    });
    g.stroke();
    g.lineWidth = 5;
    for (let i = 1; i < this.pts.length; i++) {
      const a = S(this.pts[i - 1].w), b = S(this.pts[i].w);
      g.strokeStyle = this.pts[i - 1].color;
      g.beginPath();
      g.moveTo(a[0], a[1]);
      g.lineTo(b[0], b[1]);
      g.stroke();
    }
    // コントロールライン
    if (this.line) {
      const [x, y] = S(this.line.w);
      g.strokeStyle = '#111418';
      g.lineWidth = 4;
      g.beginPath();
      if (this.line.dx != null) {
        // 走る向き（東・北）に直角。画面は y が下向きなので北を反転
        const px = -this.line.dy, py = -this.line.dx;
        g.moveTo(x - px * 14, y - py * 14);
        g.lineTo(x + px * 14, y + py * 14);
      } else {
        g.arc(x, y, 7, 0, Math.PI * 2);
      }
      g.stroke();
    }
    // 始まりと終わり
    if (this.pts.length) {
      const [sx, sy] = S(this.pts[0].w);
      const [ex, ey] = S(this.pts[this.pts.length - 1].w);
      g.lineWidth = 3;
      g.strokeStyle = '#ffffff';
      g.fillStyle = '#16a34a';
      g.beginPath();
      g.arc(sx, sy, 6, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      g.fillStyle = '#111418';
      g.beginPath();
      g.arc(ex, ey, 6, 0, Math.PI * 2);
      g.fill();
      g.stroke();
    }
    // 波形でなぞった位置
    if (this.cursor) {
      const [x, y] = S(this.cursor);
      g.fillStyle = '#0369a1';
      g.strokeStyle = '#ffffff';
      g.lineWidth = 3;
      g.beginPath();
      g.arc(x, y, 8, 0, Math.PI * 2);
      g.fill();
      g.stroke();
    }
  }
}

// 履歴の小さな絵（地図なし）：thumb は track.js の thumbnail() の結果、vmax で色を決める
export function drawThumb(canvas, thumb, colorOf) {
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth || 72, H = canvas.clientHeight || 72;
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  if (!thumb || thumb.length < 2) return;
  const pad = 8;
  const P = (p) => [pad + p[0] * (W - 2 * pad), pad + p[1] * (H - 2 * pad)];
  g.lineWidth = 3;
  g.lineCap = 'round';
  for (let i = 1; i < thumb.length; i++) {
    const a = P(thumb[i - 1]), b = P(thumb[i]);
    g.strokeStyle = colorOf(thumb[i - 1][2]);
    g.beginPath();
    g.moveTo(a[0], a[1]);
    g.lineTo(b[0], b[1]);
    g.stroke();
  }
}
