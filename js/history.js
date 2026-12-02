// 履歴（走行の一覧）と、走行の詳細（地図・波形・ラップ）。明るい画面。
import { listRecords, listRuns, getRows, deleteRecord, deleteRun } from './db.js';
import { toCsv, csvFileName } from './csv.js';
import {
  fixesFromRows, tripSummary, thumbnail, computeLaps, lineDirection, rampColor, colorRange, interpAt,
} from './track.js';
import { TrackMap, drawThumb } from './map.js';
import { WaveChart, fmtClock } from './waves.js';

const $ = (id) => document.getElementById(id);
const WEEK = ['日', '月', '火', '水', '木', '金', '土'];

export function fmtLap(s) {
  if (s == null || !Number.isFinite(s)) return '--';
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return m ? `${m}:${r.toFixed(2).padStart(5, '0')}` : r.toFixed(2);
}
function fmtDur(s) {
  if (!Number.isFinite(s)) return '--';
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = Math.floor(s % 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}
function dateText(ms) {
  const d = new Date(ms);
  const today = new Date();
  const same = d.toDateString() === today.toDateString();
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return same ? `今日 ${hm}` : `${d.getMonth() + 1}月${d.getDate()}日（${WEEK[d.getDay()]}）${hm}`;
}
function speedColorFn(vmaxKmh) {
  const hi = Math.max(40, vmaxKmh || 100);
  return (v) => (v == null ? '#9aa3ad' : rampColor((v * 3.6) / hi));
}
function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

// opts：{ toast, shareFile, liveRecordId: () => id | null }
export function initHistory(opts) {
  let detail = null; // 開いている走行
  const map = new TrackMap($('dtMap'));
  const map2 = new TrackMap($('dtMap2'));
  const waves = new WaveChart($('dtWaves'), (t) => onCursor(t));

  // ---------------- 一覧 ----------------
  async function render() {
    const [recs, runs] = await Promise.all([listRecords(), listRuns()]);
    const items = [
      ...recs.map((r) => ({ kind: 'rec', at: r.startedAt, r })),
      ...runs.map((r) => ({ kind: 'run', at: r.at, r })),
    ].sort((a, b) => b.at - a.at);
    const b100 = runs.filter((r) => r.t100 != null).reduce((m, r) => (!m || r.t100 < m.t100 ? r : m), null);
    const b400 = runs.filter((r) => r.t400 != null).reduce((m, r) => (!m || r.t400 < m.t400 ? r : m), null);
    const bl = recs
      .filter((r) => r.summary && r.summary.bestLap != null)
      .reduce((m, r) => (!m || r.summary.bestLap < m.summary.bestLap ? r : m), null);
    $('hiBest').innerHTML =
      `<div><b class="n">${b100 ? b100.t100.toFixed(2) : '--'}</b><span>ベスト 0-100</span></div>` +
      `<div><b class="n">${b400 ? b400.t400.toFixed(2) : '--'}</b><span>ベスト 0-400</span></div>` +
      `<div><b class="n">${bl ? fmtLap(bl.summary.bestLap) : '--'}</b><span>ベストラップ</span></div>`;
    const box = $('hiList');
    box.innerHTML = items.length ? '' : '<div class="empty">まだ記録がありません。G メーターの「記録開始」か、加速タイム・ラップで計測すると、ここに並びます。</div>';
    for (const it of items) {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'hi-item';
      const live = it.kind === 'rec' && opts.liveRecordId() === it.r.id;
      let title, big, unit, sub, thumb, vmax;
      if (it.kind === 'rec') {
        const r = it.r, s = r.summary || {};
        title = `${WEEK[new Date(r.startedAt).getDay()]}曜日 走行${live ? '（記録中）' : ''}`;
        big = s.distance != null ? (s.distance / 1000).toFixed(1) : '--';
        unit = 'km';
        const parts = [];
        if (s.lapCount) parts.push(`${s.lapCount} 周・ベスト ${fmtLap(s.bestLap)}`);
        if (r.endedAt) parts.push(fmtDur((r.endedAt - r.startedAt) / 1000));
        if (s.vmaxKmh != null) parts.push(`最高 ${s.vmaxKmh.toFixed(0)} km/h`);
        if (r.peaks) parts.push(`${r.peaks.combined.toFixed(2)} G`);
        if (!r.endedAt && !live) parts.push('途中で終了');
        sub = parts.join('・');
        thumb = s.thumb;
        vmax = s.vmaxKmh;
        it.label = r.line ? 'ラップ' : 'G メーター';
      } else {
        const r = it.r;
        title = r.t100 != null ? '0-100 km/h' : '0-400 m';
        big = r.t100 != null ? r.t100.toFixed(2) : r.t400 != null ? r.t400.toFixed(2) : '--';
        unit = '秒';
        sub = [
          r.t100 != null && r.t400 != null ? `0-400 m ${r.t400.toFixed(2)} 秒` : '',
          `目安 ±${(r.t100 != null ? r.est100 : r.est400).toFixed(2)} 秒`,
        ].filter(Boolean).join('・');
        if (r === b100 || (r.t100 == null && r === b400)) unit += '　★ ベスト';
        const fx = (r.track || []).map(([t, v, lat, lon]) => ({ t, v, lat, lon })).filter((f) => f.lat != null);
        thumb = thumbnail(fx);
        vmax = r.vmaxKmh;
        it.label = '加速タイム';
      }
      el.innerHTML =
        `<canvas class="hi-thumb" aria-hidden="true"></canvas><div class="hi-body">` +
        `<div class="hi-date">${dateText(it.at)}・${it.label}</div>` +
        `<div class="hi-title">${esc(title)}</div>` +
        `<div class="hi-big"><b class="n">${big}</b> <span>${unit}</span></div>` +
        `<div class="hi-sub">${esc(sub)}</div></div>`;
      el.addEventListener('click', () => (live ? opts.toast('記録中です。止めてから開いてください') : open(it)));
      box.appendChild(el);
      drawThumb(el.querySelector('canvas'), thumb, speedColorFn(vmax));
    }
  }

  // ---------------- 詳細 ----------------
  async function open(it) {
    const page = $('pageDetail');
    page.hidden = false;
    page.scrollTop = 0;
    $('dtTitle').textContent = '読み込み中…';
    let fixes, g = null, line = null, stats;
    if (it.kind === 'rec') {
      const r = it.r;
      const rows = await getRows(r.id);
      fixes = fixesFromRows(rows, r.startedAt);
      g = { t: rows.map((x) => x[0]), lon: rows.map((x) => x[3]), lat: rows.map((x) => x[4]) };
      line = r.line ? { ...r.line } : null;
      if (line && line.dx == null) Object.assign(line, lineDirection(line, fixes) || {});
      const s = tripSummary(fixes);
      const dur = r.endedAt ? (r.endedAt - r.startedAt) / 1000 : rows.length ? rows[rows.length - 1][0] : 0;
      stats = {
        big: fmtDur(dur),
        bigLbl: '時間',
        cells: [
          [(s.distance / 1000).toFixed(2), '距離（km）'],
          [(s.vmax * 3.6).toFixed(0), '最高（km/h）'],
          [null, ''],
          [(s.vavg * 3.6).toFixed(1), '平均（km/h）'],
          [r.peaks ? Math.max(r.peaks.left, -r.peaks.right).toFixed(2) : '--', '最大横 G'],
          [r.peaks ? (-r.peaks.brake).toFixed(2) : '--', '最大減速 G'],
        ],
      };
      detail = { it, fixes, g, line, rows };
    } else {
      const r = it.r;
      fixes = (r.track || []).map(([t, v, lat, lon, acc]) => ({ t: t - r.t0, v, lat, lon, acc })).filter((f) => f.lat != null);
      stats = {
        big: r.t100 != null ? r.t100.toFixed(2) : r.t400 != null ? r.t400.toFixed(2) : '--',
        bigLbl: r.t100 != null ? '0-100 km/h（秒）' : '0-400 m（秒）',
        cells: [
          [r.t400 != null ? r.t400.toFixed(2) : '--', '0-400 m（秒）'],
          [r.v400kmh != null ? r.v400kmh.toFixed(0) : '--', '400 m 地点 km/h'],
          [r.maxG ? r.maxG.toFixed(2) : '--', '最高 G'],
          [`±${(r.t100 != null ? r.est100 : r.est400).toFixed(2)}`, '精度の目安（秒）'],
          [r.dtAvg != null ? r.dtAvg.toFixed(2) : '--', 'GPS 更新間隔（秒）'],
          [r.accAvg != null ? r.accAvg.toFixed(1) : '--', 'GPS 精度（m）'],
        ],
      };
      detail = { it, fixes, g: null, line: null, rows: null };
    }
    // ラップ
    detail.laps = detail.line && detail.line.dx != null ? computeLaps(fixes, detail.line) : [];
    const best = detail.laps.reduce((m, l) => (!m || l.time < m.time ? l : m), null);
    detail.best = best;
    if (it.kind === 'rec') stats.cells[2] = [best ? fmtLap(best.time) : '--', 'ベストラップ'];

    $('dtTitle').textContent = `${dateText(it.at)}・${it.kind === 'rec' ? `${WEEK[new Date(it.at).getDay()]}曜日 走行` : '加速タイム'}`;
    $('dtBig').textContent = stats.big;
    $('dtBigLbl').textContent = stats.bigLbl;
    $('dtStats').innerHTML = stats.cells.map(([v, l]) => `<div><b class="n">${v ?? '--'}</b><span>${l}</span></div>`).join('');
    $('dtShare').hidden = it.kind !== 'rec';
    $('dtShare').textContent = 'CSV を作る';
    $('dtShare').classList.remove('primary');
    detail.file = null;
    // 色分けの切り替え（G が無い走行は車速だけ）
    document.querySelectorAll('#dtColor button').forEach((b) => {
      b.disabled = b.dataset.c !== 'speed' && !(fixes.length && fixes.some((f) => f.lonG != null));
      b.classList.toggle('on', b.dataset.c === 'speed');
    });
    setTab('map');
    applyColor('speed');
    map.fit();
    map.setLine(detail.line);
    map2.setLine(detail.line);
    // 波形の範囲の切り替え：走行全体＋各ラップ
    const chips = $('dtChips');
    chips.innerHTML = '';
    const ranges = [{ label: '走行全体', r: fixes.length ? [fixes[0].t, fixes[fixes.length - 1].t] : [0, 1] }];
    if (detail.g && detail.g.t.length) ranges[0].r = [Math.min(ranges[0].r[0], detail.g.t[0]), Math.max(ranges[0].r[1], detail.g.t[detail.g.t.length - 1])];
    for (const l of detail.laps) ranges.push({ label: `LAP ${l.n}${l === best ? ' ★' : ''}`, r: [l.t0, l.t1] });
    ranges.forEach((x, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = x.label;
      b.className = i === 0 ? 'on' : '';
      b.addEventListener('click', () => {
        chips.querySelectorAll('button').forEach((c) => c.classList.remove('on'));
        b.classList.add('on');
        waves.setData(fixes, detail.g, x.r);
        readout(null);
      });
      chips.appendChild(b);
    });
    detail.ranges = ranges;
    waves.setData(fixes, detail.g, ranges[0].r);
    readout(null);
    renderLaps();
  }

  function applyColor(mode) {
    const f = detail.fixes;
    let vals, lo, hi, unit;
    if (mode === 'speed') {
      vals = f.map((x) => (x.v != null ? x.v * 3.6 : NaN));
      [lo, hi] = colorRange(vals);
      unit = 'km/h';
    } else if (mode === 'lat') {
      vals = f.map((x) => (x.latG != null ? Math.abs(x.latG) : NaN));
      [lo, hi] = [0, Math.max(0.3, colorRange(vals)[1])];
      unit = 'G（横）';
    } else {
      vals = f.map((x) => (x.lonG != null ? x.lonG : NaN));
      const [a, b] = colorRange(vals);
      [lo, hi] = [Math.min(a, -0.2), Math.max(b, 0.2)];
      unit = 'G（前後・加速＋）';
    }
    const colors = vals.map((v) => rampColor((v - lo) / (hi - lo)));
    map.setTrack(f, colors);
    map2.setTrack(f, colors);
    const d = mode === 'speed' ? 0 : 2;
    const mid = [0.25, 0.5, 0.75].map((u) => (lo + (hi - lo) * u).toFixed(d));
    $('dtLegend').innerHTML = `<span>${lo.toFixed(d)}</span><span>${mid.join('</span><span>')}</span><span>${hi.toFixed(d)} ${unit}</span>`;
  }
  document.querySelectorAll('#dtColor button').forEach((b) =>
    b.addEventListener('click', () => {
      document.querySelectorAll('#dtColor button').forEach((x) => x.classList.toggle('on', x === b));
      applyColor(b.dataset.c);
    }),
  );

  function setTab(t) {
    document.querySelectorAll('#dtTabs button').forEach((b) => b.classList.toggle('on', b.dataset.t === t));
    $('dtPaneMap').hidden = t !== 'map';
    $('dtPaneWaves').hidden = t !== 'waves';
    $('dtPaneLaps').hidden = t !== 'laps';
    if (t === 'map') map.render();
    if (t === 'waves') {
      map2.fit();
      waves.draw();
    }
  }
  document.querySelectorAll('#dtTabs button').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.t)));

  function onCursor(t) {
    readout(t);
    const lat = interpAt(detail.fixes, t, 'lat'), lon = interpAt(detail.fixes, t, 'lon');
    map2.setCursor(lat, lon);
  }
  function readout(t) {
    const el = $('dtReadout');
    if (t == null) {
      el.innerHTML = '<span class="hint">指 1 本でなぞると、その時刻の値と地図上の位置を表示。指 2 本で広げると時間を拡大（「全体表示」で戻る）</span>';
      map2.setCursor(null);
      return;
    }
    const v = interpAt(detail.fixes, t, 'v');
    let lonG = null, latG = null;
    if (detail.g) {
      // いちばん近い行
      const ts = detail.g.t;
      let lo = 0, hi = ts.length - 1;
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (ts[m] < t) lo = m;
        else hi = m;
      }
      const i = Math.abs(ts[lo] - t) < Math.abs(ts[hi] - t) ? lo : hi;
      lonG = detail.g.lon[i];
      latG = detail.g.lat[i];
    }
    const latTxt = Number.isFinite(latG) ? `${latG >= 0 ? '左旋回' : '右旋回'} ${Math.abs(latG).toFixed(2)}` : '--';
    el.innerHTML =
      `<div><span>時刻</span><b class="n">${fmtClock(t - detail.ranges[0].r[0])}</b></div>` +
      `<div><span>速度</span><b class="n">${v != null ? (v * 3.6).toFixed(0) : '--'}</b></div>` +
      `<div><span>前後 G</span><b class="n" style="color:#c2410c">${Number.isFinite(lonG) ? (lonG >= 0 ? '+' : '') + lonG.toFixed(2) : '--'}</b></div>` +
      `<div><span>横 G</span><b class="n" style="color:#4f46e5">${latTxt}</b></div>`;
  }

  function renderLaps() {
    const box = $('dtLaps');
    const laps = detail.laps;
    if (!laps.length) {
      box.innerHTML = `<div class="empty">${detail.it.kind === 'rec' ? 'この走行にはラップがありません。ラップ画面でコントロールラインを決めてから走ると、周ごとのタイムが出ます。' : '加速タイムの計測にはラップはありません。'}</div>`;
      return;
    }
    const best = detail.best;
    const avg = laps.reduce((a, l) => a + l.time, 0) / laps.length;
    const sd = Math.sqrt(laps.reduce((a, l) => a + (l.time - avg) ** 2, 0) / laps.length);
    const worst = Math.max(...laps.map((l) => l.time - best.time), 0.01);
    box.innerHTML =
      `<div class="lp-best"><span>ベストラップ（LAP ${best.n}）</span><b class="n">${fmtLap(best.time)}</b></div>` +
      `<div class="lp-sum"><div><b class="n">${fmtLap(avg)}</b><span>平均</span></div><div><b class="n">${sd.toFixed(2)} s</b><span>ばらつき（σ）</span></div><div><b class="n">${laps.length}</b><span>周</span></div></div>` +
      `<div class="lp-table"><div class="lp-row lp-head"><span>周</span><span>タイム</span><span>ベストとの差</span><span>最高</span></div>` +
      laps
        .map((l) => {
          const d = l.time - best.time;
          const isBest = l === best;
          return (
            `<button type="button" class="lp-row${isBest ? ' best' : ''}" data-n="${l.n}"><span>${l.n}${isBest ? ' ★' : ''}</span><b class="n">${fmtLap(l.time)}</b>` +
            `<span class="lp-bar">${isBest ? 'ベスト' : `<i style="width:${Math.max(4, (d / worst) * 90)}px"></i>+${d.toFixed(2)}`}</span><span>${(l.vmax * 3.6).toFixed(0)}</span></button>`
          );
        })
        .join('') +
      `</div><p class="hint">周をタップすると、その周の波形を表示します。ラップの目安は ±${laps[0].est.toFixed(2)} 秒くらい（GPS の更新間隔による）。</p>`;
    box.querySelectorAll('.lp-row[data-n]').forEach((b) =>
      b.addEventListener('click', () => {
        const n = Number(b.dataset.n);
        setTab('waves');
        const chip = [...$('dtChips').querySelectorAll('button')][n];
        if (chip) chip.click();
      }),
    );
  }

  $('dtBack').addEventListener('click', () => {
    $('pageDetail').hidden = true;
    detail = null;
  });
  $('dtShare').addEventListener('click', async () => {
    const r = detail.it.r;
    // iOS の共有シートは「押した直後」でないと開けないので、作る → 押して共有 の 2 段階
    if (!detail.file) {
      const csv = toCsv(r, detail.rows);
      detail.file = new File([csv], csvFileName(r), { type: 'text/csv' });
      $('dtShare').textContent = `共有する（${(detail.file.size / 1024).toFixed(0)} KB）`;
      $('dtShare').classList.add('primary');
      return;
    }
    await opts.shareFile(detail.file);
  });
  $('dtDelete').addEventListener('click', async () => {
    const it = detail.it;
    if (!confirm(`${dateText(it.at)} の記録を削除します。元に戻せません。よろしいですか？`)) return;
    if (it.kind === 'rec') await deleteRecord(it.r.id);
    else await deleteRun(it.r.id);
    $('pageDetail').hidden = true;
    detail = null;
    opts.toast('削除しました');
    render();
  });

  return { render };
}
