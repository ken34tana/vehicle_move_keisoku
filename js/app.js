// 画面の動き（センサー → 計算 → 表示・記録）
import {
  MOUNT_PRESETS, SMOOTHING, stationaryStats, detectSign, buildFrame, setForward, toVehicleG,
  ForwardLearner, LowPass, PeakHold, gpsSpeed, latLabel, lonLabel, mountTiltDeg,
} from './calc.js';
import { requestMotionPermission, Motion, Gps, ScreenLock } from './sensors.js';
import { Recorder } from './recorder.js';
import { listRecords, getRows, deleteRecord, requestPersist, addRun, listRuns, deleteRun } from './db.js';
import { LaunchTimer, computeRun } from './launch.js';
import { toCsv, csvFileName } from './csv.js';

const VERSION = self.APP_VERSION || '?';
const $ = (id) => document.getElementById(id);

// ---------------- 設定（端末の中の localStorage に保存） ----------------
const DEFAULTS = {
  fwdMode: 'preset', // 'preset' | 'auto'
  preset: 'screen_to_driver',
  signMode: 'auto', // 'auto' | 'normal' | 'invert'
  smoothing: 'mid',
  range: 1.0,
  circle: 1.0,
  trail: 3,
  safetyOk: false,
  mode: 'g', // 'g'：G メーター、'launch'：加速タイム
};
function load(key, def) {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    return v == null ? def : v;
  } catch (_) {
    return def;
  }
}
function save(key, v) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch (_) {
    /* 保存できない（プライベートブラウズ等） */
  }
}
const settings = { ...DEFAULTS, ...load('vmk.settings', {}) };
const saveSettings = () => save('vmk.settings', settings);
// ゼロ点：{ g0, signDetected (+1/-1/0), at, magG, stdG, autoFwd: 学習した前方向 or null }
let calib = load('vmk.calib', null);

// ---------------- 状態 ----------------
let frame = null; // 車両座標系（calc.js の buildFrame）
let learner = null; // 前方向の自動学習
let lpLon = new LowPass(SMOOTHING[settings.smoothing].tau);
let lpLat = new LowPass(SMOOTHING[settings.smoothing].tau);
const peaks = new PeakHold();
const trail = []; // [{t, lon, lat}]
let cur = { lon: NaN, lat: NaN };
let lastT = null;
let lastSampleWall = 0;
let rateEst = 0; // サンプル周波数の目安
let zeroBuf = null; // ゼロ点合わせ中の生データ
let gpsPrev = null;
let gpsInfo = { v: null, acc: null, at: 0, err: null, dtAvg: null };
let wakeState = 'off';
let pendingReload = false;
const recorder = new Recorder();

// ---------------- 前方向・符号 → 座標系 ----------------
function effectiveSign() {
  if (settings.signMode === 'normal') return 1;
  if (settings.signMode === 'invert') return -1;
  return calib && calib.signDetected ? calib.signDetected : 1;
}
function signSourceText() {
  if (settings.signMode === 'normal') return '標準（手動）';
  if (settings.signMode === 'invert') return '反転（手動）';
  if (!calib) return '-';
  if (calib.signDetected === 1) return '標準（自動判定）';
  if (calib.signDetected === -1) return '反転（自動判定）';
  return '標準（判定できず）';
}

// 設定とゼロ点から座標系を作り直す。問題があれば文言を返す
function rebuildFrame() {
  frame = null;
  learner = null;
  if (!calib) return null;
  try {
    frame = buildFrame(calib.g0, effectiveSign(), null);
    if (settings.fwdMode === 'preset') {
      setForward(frame, MOUNT_PRESETS[settings.preset].fwd);
    } else if (calib.autoFwd) {
      setForward(frame, calib.autoFwd);
    } else {
      learner = new ForwardLearner(frame);
    }
  } catch (e) {
    frame = null;
    return e.message;
  }
  resetFilters();
  return null;
}
function resetFilters() {
  const tau = SMOOTHING[settings.smoothing].tau;
  lpLon = new LowPass(tau);
  lpLat = new LowPass(tau);
  trail.length = 0;
}

// ---------------- 加速度センサー 1 回ごと ----------------
function onMotion(t, r) {
  lastSampleWall = performance.now();
  if (lastT != null) {
    const dt = t - lastT;
    if (dt > 0 && dt < 0.5) rateEst = rateEst ? rateEst * 0.95 + (1 / dt) * 0.05 : 1 / dt;
  }
  const dt = lastT == null ? 0 : Math.max(0, Math.min(0.5, t - lastT));
  lastT = t;
  if (zeroBuf) zeroBuf.push(r);
  if (!frame || (!frame.fwd && !learner)) {
    recorder.sample(t, { lon: NaN, lat: NaN }, { lon: NaN, lat: NaN });
    return;
  }
  if (learner && !frame.fwd) {
    const f = learner.push(t, r);
    if (f) {
      setForward(frame, f);
      calib.autoFwd = f;
      save('vmk.calib', calib);
      learner = null;
      toast('前方向が決まりました');
      updateNotices();
    }
  }
  if (!frame.fwd) {
    recorder.sample(t, { lon: NaN, lat: NaN }, { lon: NaN, lat: NaN });
    return;
  }
  const v = toVehicleG(frame, r);
  if (settings.mode === 'launch') launch.onAccel(performance.timeOrigin / 1000 + t, lpLaunch.step(v.lon, dt));
  const lon = lpLon.step(v.lon, dt);
  const lat = lpLat.step(v.lat, dt);
  cur = { lon, lat };
  peaks.update(lon, lat);
  trail.push({ t, lon, lat });
  const keep = settings.trail;
  while (trail.length && trail[0].t < t - keep) trail.shift();
  recorder.sample(t, v, cur);
}

// ---------------- GPS 1 回ごと ----------------
function onGps(fix) {
  const sp = gpsSpeed(gpsPrev ? { ...gpsPrev, t: gpsPrev.fixMs / 1000 } : null, { ...fix, t: fix.fixMs / 1000 });
  if (gpsPrev) {
    const d = (fix.fixMs - gpsPrev.fixMs) / 1000;
    if (d > 0 && d < 10) gpsInfo.dtAvg = gpsInfo.dtAvg ? gpsInfo.dtAvg * 0.8 + d * 0.2 : d;
  }
  gpsPrev = fix;
  gpsInfo = { ...gpsInfo, v: sp.v, src: sp.src, acc: fix.acc, at: performance.now(), err: null };
  recorder.gps(fix, sp.v, sp.src);
  if (settings.mode === 'launch' && sp.v != null) {
    const ev = launch.onGps({ t: fix.fixMs / 1000, v: sp.v, acc: fix.acc, lat: fix.lat, lon: fix.lon });
    if (ev) onLaunchEvent(ev);
  }
}

// ---------------- 加速タイム（0-100・0-400） ----------------
const launch = new LaunchTimer();
const lpLaunch = new LowPass(0.05); // 動き出しの検出用（軽いならし）
let lastResult = null; // 直近の結果
let lastAbort = null;

async function onLaunchEvent(ev) {
  if (ev.type === 'ready') {
    lastAbort = null;
  } else if (ev.type === 'start') {
    lastResult = null;
    lastAbort = null;
  } else if (ev.type === 'finish' && ev.result) {
    lastResult = ev.result;
    const run = {
      at: Math.round(ev.result.t0 * 1000),
      ...ev.result,
      reason: ev.reason,
      track: ev.fixes.map((f) => [f.t, f.v, f.lat, f.lon, f.acc]),
      version: VERSION,
    };
    try {
      await addRun(run);
    } catch (e) {
      toast('結果を保存できませんでした：' + e.message);
    }
    toast(
      ev.result.t100 != null
        ? `0-100 km/h ${ev.result.t100.toFixed(2)} 秒`
        : `0-400 m ${ev.result.t400.toFixed(2)} 秒`,
    );
  } else if (ev.type === 'abort') {
    lastAbort = ev.reason || '中止しました';
  }
  renderLaunch();
}

function fmtT(v) {
  return v == null ? '--.--' : v.toFixed(2);
}
const METHOD_TEXT = { g: 'G で検出', gps: 'GPS で推定', 'gps-still': 'GPS（最後に止まっていた時刻）' };

function renderLaunch() {
  if (settings.mode !== 'launch') return;
  const st = $('ltState');
  const gpsOk = gpsInfo.at && performance.now() - gpsInfo.at < 3000;
  let cls = 'wait';
  let html = '';
  if (!gpsOk) {
    html = 'GPS を待っています<small>空が開けた場所で、GPS の札が緑になるまで待ってください</small>';
  } else if (launch.state === 'wait_stop') {
    html = '停車してください<small>止まって 2 秒たつと「準備OK」になります</small>';
    if (lastResult) {
      cls = 'done';
      html = '計測しました<small>次の計測は、停車すると自動で準備OKになります</small>';
    } else if (lastAbort) html = `${lastAbort}<small>停車すると、もう一度準備OKになります</small>`;
  } else if (launch.state === 'ready') {
    cls = 'ready';
    html = '準備OK<small>そのまま発進すると自動で計測が始まります</small>';
  } else if (launch.state === 'running') {
    cls = 'running';
    html = '計測中<small>400 m を走るか、アクセルを戻すと自動で終わります</small>';
  }
  st.className = 'lt-state ' + cls;
  st.innerHTML = html;

  let r = lastResult;
  if (launch.state === 'running' && launch.run && launch.run.t0 != null) r = computeRun(launch.run);
  $('lt100').textContent = fmtT(r && r.t100);
  $('lt400').textContent = fmtT(r && r.t400);
  $('lt100e').textContent = r && r.t100 != null ? `目安 ±${r.est100.toFixed(2)} 秒` : '';
  $('lt400e').textContent =
    r && r.t400 != null ? `目安 ±${r.est400.toFixed(2)} 秒　400 m 地点 ${r.v400kmh.toFixed(0)} km/h` : '';
  if (lastResult && launch.state !== 'running') {
    const x = lastResult;
    $('ltDetail').innerHTML =
      `<span>動き出し</span><span>${METHOD_TEXT[x.method] || '-'}</span>` +
      `<span>GPS の更新間隔</span><span>平均 ${x.dtAvg != null ? x.dtAvg.toFixed(2) : '-'} 秒／最大 ${x.dtMax != null ? x.dtMax.toFixed(2) : '-'} 秒</span>` +
      `<span>GPS の精度</span><span>平均 ${x.accAvg != null ? x.accAvg.toFixed(1) : '-'} m／最悪 ${x.accMax != null ? x.accMax.toFixed(1) : '-'} m</span>` +
      `<span>最高 G</span><span>${x.maxG ? x.maxG.toFixed(2) + ' G' : '-（ゼロ点未設定）'}</span>` +
      `<span>途中</span><span>${x.splits.map((p) => `0-${p.kmh} ${p.time.toFixed(2)}`).join('　') || '-'}</span>` +
      `<span>精度の注意</span><span>GPS は約 1 秒に 1 回の更新なので、目安ほどの誤差があります。GPS の速度そのものの遅れは目安に含みません。</span>`;
  } else $('ltDetail').innerHTML = '';
}

function updateLaunchLive() {
  if (settings.mode !== 'launch') return;
  const gpsOk = gpsInfo.at && performance.now() - gpsInfo.at < 3000;
  $('ltSpd').textContent = gpsOk && gpsInfo.v != null ? (gpsInfo.v * 3.6).toFixed(0) : '--';
  if (launch.state === 'running') {
    const t0 = launch.liveT0();
    $('ltEl').textContent = t0 != null ? Math.max(0, Date.now() / 1000 - t0).toFixed(1) : '--';
    $('ltDist').textContent = launch.run && launch.run.t0 != null ? computeRun(launch.run).distance.toFixed(0) : '--';
  } else if (lastResult) {
    $('ltEl').textContent = '--';
    $('ltDist').textContent = lastResult.distance.toFixed(0);
  } else {
    $('ltEl').textContent = '--';
    $('ltDist').textContent = '--';
  }
  renderLaunch();
}

// ---------------- 加速タイムの履歴 ----------------
async function openRuns() {
  openSheet('sheetRuns');
  await renderRuns();
}
async function renderRuns() {
  const box = $('runList');
  const runs = await listRuns();
  const b100 = runs.filter((r) => r.t100 != null).reduce((m, r) => (!m || r.t100 < m.t100 ? r : m), null);
  const b400 = runs.filter((r) => r.t400 != null).reduce((m, r) => (!m || r.t400 < m.t400 ? r : m), null);
  $('runBest').innerHTML =
    `<div><div class="lbl">ベスト 0-100 km/h</div><b>${b100 ? b100.t100.toFixed(2) : '--.--'}</b> 秒</div>` +
    `<div><div class="lbl">ベスト 0-400 m</div><b>${b400 ? b400.t400.toFixed(2) : '--.--'}</b> 秒</div>`;
  if (!runs.length) {
    box.innerHTML = '<div class="empty">まだ計測がありません</div>';
    return;
  }
  box.innerHTML = '';
  for (const r of runs) {
    const d = new Date(r.at);
    const it = document.createElement('div');
    it.className = 'rec-item';
    const s100 = r === b100 ? '<span class="star">★</span>' : '';
    const s400 = r === b400 ? '<span class="star">★</span>' : '';
    it.innerHTML =
      `<div class="t">${d.toLocaleDateString('ja-JP')} ${d.toLocaleTimeString('ja-JP')}</div>` +
      `<div class="m">0-100 <b>${fmtT(r.t100)}</b> 秒${s100}${r.t100 != null ? `（±${r.est100.toFixed(2)}）` : ''}　` +
      `0-400 <b>${fmtT(r.t400)}</b> 秒${s400}${r.t400 != null ? `（±${r.est400.toFixed(2)}、${r.v400kmh.toFixed(0)} km/h）` : ''}</div>` +
      `<div class="m">${METHOD_TEXT[r.method] || ''}　GPS 平均 ${r.dtAvg != null ? r.dtAvg.toFixed(2) : '-'} 秒間隔・精度 ${r.accAvg != null ? r.accAvg.toFixed(1) : '-'} m　最高 G ${r.maxG ? r.maxG.toFixed(2) : '-'}</div>` +
      `<div class="acts"><span></span><button class="btn small danger del">削除</button></div>`;
    it.querySelector('.del').addEventListener('click', async () => {
      if (!confirm(`${d.toLocaleString('ja-JP')} の計測を削除します。よろしいですか？`)) return;
      await deleteRun(r.id);
      renderRuns();
    });
    box.appendChild(it);
  }
}

// ---------------- モード（G メーター／加速タイム） ----------------
function setMode(m) {
  settings.mode = m;
  saveSettings();
  document.body.classList.toggle('mode-launch', m === 'launch');
  $('viewLaunch').hidden = m !== 'launch';
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
  // 下のボタン：加速タイムでは「ピーク消去」の代わりに「履歴・ベスト」
  $('btnPeak').innerHTML = m === 'launch' ? '履歴・<br>ベスト' : 'ピーク<br>消去';
  launch.reset();
  lastResult = null;
  lastAbort = null;
  renderLaunch();
  resizeCanvas();
}
document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
function onGpsError(msg) {
  gpsInfo.err = msg;
  updateNotices();
}

const motion = new Motion(onMotion);
const gps = new Gps(onGps, onGpsError);
const screenLock = new ScreenLock((s) => {
  wakeState = s;
  updateNotices();
});

// ---------------- センサー開始 ----------------
$('btnStart').addEventListener('click', () => {
  // iOS：許可の要求はボタンを押した処理の中ですぐに呼ぶ
  const perm = requestMotionPermission();
  screenLock.on(); // 計測中は画面を消さない
  gps.start();
  perm
    .then((p) => {
      if (p !== 'granted') {
        $('startMsg').textContent =
          '加速度センサーの利用が許可されませんでした。アプリを完全に閉じてから開き直し、もう一度「センサーを開始」を押して「許可」を選んでください。';
        return;
      }
      motion.start();
      $('startPane').hidden = true;
      requestPersist();
      // しばらくしても値が来なければ知らせる
      setTimeout(() => {
        if (motion.count === 0) {
          addNoticeOnce('nomotion', 'bad', '加速度センサーの値が届きません。アプリを閉じて開き直してください。');
        }
      }, 2000);
    })
    .catch((e) => {
      $('startMsg').textContent = 'センサーを開始できませんでした：' + e.message;
    });
});

// ---------------- 下のボタン ----------------
$('btnPeak').addEventListener('click', () => {
  if (settings.mode === 'launch') return openRuns();
  peaks.reset();
  toast('ピークを消去しました');
});

$('btnZero').addEventListener('click', () => openZero());
$('btnSettings').addEventListener('click', () => openSettings());
$('btnList').addEventListener('click', () => openList());

$('btnRec').addEventListener('click', async () => {
  const b = $('btnRec');
  b.disabled = true;
  try {
    if (!recorder.active) {
      if (!frame || !frame.fwd) {
        if (!confirm('ゼロ点合わせ（前方向）がまだです。このまま記録しますか？（G の値は空欄になります）')) return;
      }
      await recorder.start({
        version: VERSION,
        calib,
        settings: { fwdMode: settings.fwdMode, preset: settings.preset, smoothing: settings.smoothing, sign: effectiveSign() },
      });
      screenLock.on();
      toast('記録を始めました');
    } else {
      const rec = await recorder.stop();
      toast(`記録を保存しました（${fmtDur((rec.endedAt - rec.startedAt) / 1000)}）`);
      if (pendingReload) location.reload();
    }
  } catch (e) {
    alert('記録でエラーが起きました：' + e.message);
  } finally {
    b.disabled = false;
    updateRecButton();
  }
});
function updateRecButton() {
  const b = $('btnRec');
  b.classList.toggle('on', recorder.active);
  b.innerHTML = recorder.active ? '記録<br>停止' : '記録<br>開始';
  $('chipRec').hidden = !recorder.active;
}

// ---------------- ゼロ点合わせ ----------------
function openZero() {
  $('zeroResult').innerHTML = '';
  $('zeroProg').hidden = true;
  $('btnZeroGo').disabled = false;
  renderZeroMode();
  openSheet('sheetZero');
}
function renderZeroMode() {
  const fwd =
    settings.fwdMode === 'preset'
      ? `取り付け向きで決める：${MOUNT_PRESETS[settings.preset].label}`
      : '自動：ゼロ点合わせのあと、止まった状態から真っすぐ加速すると決まる';
  $('zeroMode').innerHTML = `<span>前方向</span><span>${fwd}</span>`;
}
$('btnZeroGo').addEventListener('click', async () => {
  if (!motion.running) {
    $('zeroResult').innerHTML = '<span class="ng">先に「センサーを開始」してください。</span>';
    return;
  }
  if (recorder.active) {
    $('zeroResult').innerHTML = '<span class="ng">記録中はゼロ点合わせできません。記録を止めてから。</span>';
    return;
  }
  $('btnZeroGo').disabled = true;
  $('zeroResult').textContent = '測っています。スマホと車を動かさないでください…';
  const bar = $('zeroProg');
  bar.hidden = false;
  const total = 2000;
  const settle = 400; // 押したときの揺れが収まるのを待つ
  const t0 = performance.now();
  await new Promise((res) => {
    const tick = () => {
      const el = performance.now() - t0;
      if (el >= settle && !zeroBuf) zeroBuf = [];
      bar.firstElementChild.style.width = Math.min(100, (el / total) * 100) + '%';
      if (el >= total) res();
      else setTimeout(tick, 50);
    };
    tick();
  });
  const buf = zeroBuf || [];
  zeroBuf = null;
  $('btnZeroGo').disabled = false;
  const st = stationaryStats(buf);
  if (!st || st.n < 20) {
    $('zeroResult').innerHTML = '<span class="ng">センサーの値が足りません。もう一度押してください。</span>';
    return;
  }
  if (st.magG < 0.9 || st.magG > 1.1) {
    $('zeroResult').innerHTML = `<span class="ng">重力の大きさが ${st.magG.toFixed(3)} G で、1 G から離れています。センサーの調子が悪いかもしれません。</span>`;
    return;
  }
  if (st.stdG > 0.02 || st.maxDevG > 0.08) {
    $('zeroResult').innerHTML = `<span class="ng">揺れています（ばらつき ${st.stdG.toFixed(3)} G）。車を止め、スマホに触れずにもう一度。</span>`;
    return;
  }
  const newCalib = {
    g0: st.mean,
    signDetected: detectSign(st.mean, motion.beta, motion.gamma),
    at: Date.now(),
    magG: st.magG,
    stdG: st.stdG,
    autoFwd: null,
  };
  const old = calib;
  calib = newCalib;
  const err = rebuildFrame();
  if (err) {
    calib = old;
    rebuildFrame();
    $('zeroResult').innerHTML = `<span class="ng">${err}<br>設定の「取り付け向き」を確かめてください。</span>`;
    return;
  }
  save('vmk.calib', calib);
  peaks.reset();
  const tilt = mountTiltDeg(frame);
  $('zeroResult').innerHTML =
    `<div class="ok">ゼロ点を合わせました</div><div class="kv">` +
    `<span>重力の大きさ</span><span>${st.magG.toFixed(3)} G</span>` +
    `<span>ばらつき</span><span>${st.stdG.toFixed(4)} G</span>` +
    `<span>画面の傾き</span><span>鉛直から ${tilt.toFixed(0)}°</span>` +
    `<span>センサーの符号</span><span>${signSourceText()}</span>` +
    `<span>前方向</span><span>${frame.fwd ? '決定' : '未決定：止まった状態から真っすぐ加速すると決まります'}</span></div>`;
  updateNotices();
});

// ---------------- 設定 ----------------
function seg(id, items, getV, setV) {
  const el = $(id);
  el.innerHTML = '';
  for (const [v, label] of items) {
    const b = document.createElement('button');
    b.textContent = label;
    b.dataset.v = String(v);
    b.className = String(getV()) === String(v) ? 'on' : '';
    b.addEventListener('click', () => {
      setV(v);
      saveSettings();
      renderSettings();
    });
    el.appendChild(b);
  }
}
function openSettings() {
  renderSettings();
  openSheet('sheetSettings');
}
function renderSettings() {
  seg('setFwdMode', [['preset', '取り付け向きを選ぶ'], ['auto', '自動（加速で決める）']], () => settings.fwdMode, (v) => {
    settings.fwdMode = v;
    if (calib) calib.autoFwd = null;
    applyFrameChange();
  });
  $('fwdModeHint').textContent =
    settings.fwdMode === 'preset'
      ? '選んだ向きと重力の向きから前を決めます。スマホが左右（運転席側）に振れていると、その角度の分だけ前後 G が横 G に漏れます。'
      : 'ゼロ点合わせのあと、止まった状態から真っすぐ 1 秒ほど加速すると、その加速の向きを「前」とします。スマホが運転席側に振れていても正しく測れます。バックで動き出すと前後が逆になるので注意。';
  $('presetBox').hidden = settings.fwdMode !== 'preset';
  const ps = $('setPreset');
  ps.innerHTML = '';
  for (const [k, p] of Object.entries(MOUNT_PRESETS)) {
    const b = document.createElement('button');
    b.textContent = p.label;
    b.className = settings.preset === k ? 'on' : '';
    b.addEventListener('click', () => {
      settings.preset = k;
      saveSettings();
      applyFrameChange();
      renderSettings();
    });
    ps.appendChild(b);
  }
  seg('setSmooth', Object.entries(SMOOTHING).map(([k, s]) => [k, s.label.replace(/（.*）/, '')]), () => settings.smoothing, (v) => {
    settings.smoothing = v;
    resetFilters();
  });
  seg('setRange', [[0.5, '0.5 G'], [1.0, '1.0 G'], [1.5, '1.5 G']], () => settings.range, (v) => (settings.range = v));
  seg('setCircle', [[0.6, '0.6'], [0.8, '0.8'], [1.0, '1.0'], [1.2, '1.2']], () => settings.circle, (v) => (settings.circle = v));
  seg('setTrail', [[2, '2 秒'], [3, '3 秒'], [5, '5 秒'], [10, '10 秒']], () => settings.trail, (v) => (settings.trail = v));
  seg('setSign', [['auto', '自動判定'], ['normal', '標準'], ['invert', '反転']], () => settings.signMode, (v) => {
    settings.signMode = v;
    if (calib) calib.autoFwd = null; // 符号が変わると学習した前方向も変わるので学習し直し
    applyFrameChange();
  });

  $('calibInfo').innerHTML = calib
    ? `<span>合わせた日時</span><span>${new Date(calib.at).toLocaleString('ja-JP')}</span>` +
      `<span>重力の大きさ</span><span>${calib.magG.toFixed(3)} G</span>` +
      `<span>センサーの符号</span><span>${signSourceText()}</span>` +
      `<span>前方向</span><span>${frame && frame.fwd ? '決定' : '未決定'}</span>`
    : '<span>状態</span><span>まだ合わせていません</span>';
  const sr = rateEst ? `${rateEst.toFixed(0)} 回/秒` : '-';
  $('aboutInfo').innerHTML =
    `<span>版</span><span id="verText">v${VERSION}</span>` +
    `<span>オフライン起動</span><span id="swText">${swStatus}</span>` +
    `<span>加速度センサー</span><span>${sr}</span>` +
    `<span>データの保存先</span><span>この iPhone の中だけ（外部へ送信しません）</span>`;
}
function applyFrameChange() {
  const err = rebuildFrame();
  if (err) toast(err);
  updateNotices();
}

// ---------------- 記録一覧 ----------------
async function openList() {
  openSheet('sheetList');
  await renderList();
}
function fmtDur(s) {
  if (!Number.isFinite(s)) return '-';
  const m = Math.floor(s / 60);
  const ss = Math.floor(s % 60);
  return m ? `${m}分${ss}秒` : `${ss}秒`;
}
async function renderList() {
  const box = $('recList');
  let recs;
  try {
    recs = await listRecords();
  } catch (e) {
    box.innerHTML = `<div class="empty">記録を読めませんでした：${e.message}</div>`;
    return;
  }
  if (!recs.length) {
    box.innerHTML = '<div class="empty">まだ記録がありません</div>';
    return;
  }
  box.innerHTML = '';
  for (const r of recs) {
    const d = new Date(r.startedAt);
    const it = document.createElement('div');
    it.className = 'rec-item';
    const dur = r.endedAt ? fmtDur((r.endedAt - r.startedAt) / 1000) : '（途中で終了）';
    const p = r.peaks;
    const pk = p
      ? `加速 ${p.accel.toFixed(2)}　減速 ${Math.abs(p.brake).toFixed(2)}　左旋回 ${p.left.toFixed(2)}　右旋回 ${Math.abs(p.right).toFixed(2)} G`
      : '';
    const live = recorder.active && recorder.rec && recorder.rec.id === r.id;
    it.innerHTML =
      `<div class="t">${d.toLocaleDateString('ja-JP')} ${d.toLocaleTimeString('ja-JP')}${live ? '（記録中）' : ''}</div>` +
      `<div class="m">長さ ${dur}　行数 ${r.sampleCount || '-'}　GPS ${r.gpsCount || '-'} 回` +
      `${r.maxSpeedKmh ? `　最高 ${r.maxSpeedKmh.toFixed(0)} km/h` : ''}</div>` +
      `<div class="m">${pk}</div>` +
      `<div class="acts"><button class="btn small share">CSV を作る</button><button class="btn small danger del">削除</button></div>`;
    const shareBtn = it.querySelector('.share');
    let file = null;
    shareBtn.disabled = live;
    shareBtn.addEventListener('click', async () => {
      // iOS の共有シートは「押した直後」でないと開けないので、作る → 押して共有 の 2 段階
      if (!file) {
        shareBtn.disabled = true;
        shareBtn.textContent = '作っています…';
        try {
          const rows = await getRows(r.id);
          const csv = toCsv(r, rows);
          file = new File([csv], csvFileName(r), { type: 'text/csv' });
          shareBtn.textContent = `共有する（${(file.size / 1024).toFixed(0)} KB）`;
          shareBtn.classList.add('primary');
        } catch (e) {
          shareBtn.textContent = 'CSV を作る';
          alert('CSV を作れませんでした：' + e.message);
        }
        shareBtn.disabled = false;
        return;
      }
      await shareFile(file);
    });
    it.querySelector('.del').disabled = live;
    it.querySelector('.del').addEventListener('click', async () => {
      if (!confirm(`${d.toLocaleString('ja-JP')} の記録を削除します。元に戻せません。よろしいですか？`)) return;
      await deleteRecord(r.id);
      toast('削除しました');
      renderList();
    });
    box.appendChild(it);
  }
}
async function shareFile(file) {
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: file.name });
      return;
    }
  } catch (e) {
    if (e.name === 'AbortError') return; // 共有をやめた
  }
  // 共有シートが使えないとき：ファイルとしてダウンロード
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ---------------- パネルの開け閉め ----------------
function openSheet(id) {
  $(id).hidden = false;
}
function closeSheet(id) {
  $(id).hidden = true;
}
document.querySelectorAll('.sheet').forEach((s) => {
  s.querySelectorAll('[data-close]').forEach((el) => el.addEventListener('click', () => closeSheet(s.id)));
});

// ---------------- 安全の注意 ----------------
$('btnSafetyOk').addEventListener('click', () => {
  settings.safetyOk = true;
  saveSettings();
  closeSheet('sheetSafety');
});
$('btnShowSafety').addEventListener('click', () => {
  closeSheet('sheetSettings');
  openSheet('sheetSafety');
});

// ---------------- お知らせ ----------------
const extraNotices = new Map();
function addNoticeOnce(key, kind, text) {
  extraNotices.set(key, { kind, text });
  updateNotices();
}
function updateNotices() {
  const list = [];
  if (!calib) list.push(['info', '停車中に「ゼロ点合わせ」をしてください。']);
  else if (!frame) list.push(['bad', '取り付け向きと実際のスマホの向きが合いません。設定を確かめ、ゼロ点合わせをやり直してください。']);
  else if (!frame.fwd) list.push(['info', '前方向が未決定です。止まった状態から真っすぐ加速すると決まります。']);
  if (wakeState === 'unsupported' || wakeState === 'error') {
    list.push(['warn', '画面を消さない機能が使えません。計測中に画面が消えないよう、iPhone の「設定 → 画面表示と明るさ → 自動ロック」を「なし」にしてください。']);
  }
  if (gpsInfo.err) list.push(['warn', gpsInfo.err]);
  for (const n of extraNotices.values()) list.push([n.kind, n.text]);
  const box = $('notices');
  box.innerHTML = '';
  for (const [kind, text] of list) {
    const d = document.createElement('div');
    d.className = 'notice ' + (kind === 'warn' ? '' : kind);
    d.textContent = text;
    box.appendChild(d);
  }
  resizeCanvas();
}

let toastTimer = null;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2500);
}

// ---------------- G-G 図 ----------------
const cv = $('gg');
const ctx = cv.getContext('2d');
let cvSize = 0;
function resizeCanvas() {
  const wrap = cv.parentElement;
  const r = wrap.getBoundingClientRect();
  const s = Math.floor(Math.min(r.width, r.height) - 8);
  if (s <= 0) return;
  const dpr = window.devicePixelRatio || 1;
  if (s !== cvSize || cv.width !== Math.round(s * dpr)) {
    cvSize = s;
    cv.style.width = cv.style.height = s + 'px';
    cv.width = cv.height = Math.round(s * dpr);
  }
}
window.addEventListener('resize', resizeCanvas);
if ('ResizeObserver' in window) new ResizeObserver(resizeCanvas).observe(cv.parentElement);
window.addEventListener('orientationchange', () => setTimeout(resizeCanvas, 300));

function drawGG() {
  const s = cvSize;
  if (!s) return;
  const dpr = cv.width / s;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, s, s);
  const c = s / 2;
  const R = s / 2 - 18; // 範囲いっぱいの半径
  const k = R / settings.range; // 1 G あたりの画素
  // ボール表示（体が感じる力の向き）：加速でボールは下、左旋回でボールは右
  const X = (lat) => c + lat * k;
  const Y = (lon) => c + lon * k;

  // 目盛りの円
  const step = settings.range <= 0.5 ? 0.1 : 0.25;
  ctx.lineWidth = 1;
  ctx.font = '10px -apple-system, sans-serif';
  ctx.fillStyle = '#6b7580';
  for (let g = step; g <= settings.range + 1e-9; g += step) {
    ctx.strokeStyle = Math.abs(g % 0.5) < 1e-9 || Math.abs((g % 0.5) - 0.5) < 1e-9 ? '#3a424c' : '#2a3038';
    ctx.beginPath();
    ctx.arc(c, c, g * k, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillText(g.toFixed(g < 1 && step < 0.25 ? 1 : 2), c + 3, c - g * k + 11);
  }
  ctx.strokeStyle = '#3a424c';
  ctx.beginPath();
  ctx.moveTo(c - R, c);
  ctx.lineTo(c + R, c);
  ctx.moveTo(c, c - R);
  ctx.lineTo(c, c + R);
  ctx.stroke();

  // 摩擦円
  if (settings.circle <= settings.range + 1e-9) {
    ctx.strokeStyle = '#f2b134';
    ctx.setLineDash([6, 5]);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(c, c, settings.circle * k, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // 向きの文字
  ctx.fillStyle = '#8e98a3';
  ctx.font = '12px -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('減速', c, 13);
  ctx.fillText('加速', c, s - 4);
  ctx.textAlign = 'left';
  ctx.fillText('右旋回', 3, c - 4);
  ctx.textAlign = 'right';
  ctx.fillText('左旋回', s - 3, c - 4);
  ctx.textAlign = 'left';

  // ピーク（4 方向の印）
  const clamp = (v) => Math.max(-settings.range, Math.min(settings.range, v));
  ctx.strokeStyle = '#ff7a7a';
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  const tick = 8;
  const pkMarks = [
    [X(0), Y(clamp(peaks.accel)), 'h'],
    [X(0), Y(clamp(peaks.brake)), 'h'],
    [X(clamp(peaks.left)), Y(0), 'v'],
    [X(clamp(peaks.right)), Y(0), 'v'],
  ];
  ctx.beginPath();
  for (const [x, y, dir] of pkMarks) {
    if (dir === 'h') {
      ctx.moveTo(x - tick, y);
      ctx.lineTo(x + tick, y);
    } else {
      ctx.moveTo(x, y - tick);
      ctx.lineTo(x, y + tick);
    }
  }
  ctx.stroke();
  // 合成ピークの円（細い）
  if (peaks.combined > 0.02) {
    ctx.strokeStyle = 'rgba(255,122,122,.45)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(c, c, Math.min(settings.range, peaks.combined) * k, 0, Math.PI * 2);
    ctx.stroke();
  }

  // 軌跡（古いほど薄く）
  if (trail.length > 1) {
    const tEnd = trail[trail.length - 1].t;
    ctx.lineWidth = 2.5;
    for (let i = 1; i < trail.length; i++) {
      const a = trail[i - 1], b = trail[i];
      const age = (tEnd - b.t) / settings.trail;
      ctx.strokeStyle = `rgba(76,194,255,${Math.max(0.05, 0.9 * (1 - age))})`;
      ctx.beginPath();
      ctx.moveTo(X(clamp(a.lat)), Y(clamp(a.lon)));
      ctx.lineTo(X(clamp(b.lat)), Y(clamp(b.lon)));
      ctx.stroke();
    }
  }

  // 今の点
  if (Number.isFinite(cur.lon)) {
    const x = X(clamp(cur.lat)), y = Y(clamp(cur.lon));
    ctx.fillStyle = '#4cc2ff';
    ctx.shadowColor = '#4cc2ff';
    ctx.shadowBlur = 12;
    ctx.beginPath();
    ctx.arc(x, y, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(x, y, 3, 0, Math.PI * 2);
    ctx.fill();
  }
}

// ---------------- 表示の更新 ----------------
let lastNum = 0;
function frameLoop(now) {
  drawGG();
  if (now - lastNum > 66) {
    lastNum = now;
    updateNumbers(now);
    updateLaunchLive();
  }
  requestAnimationFrame(frameLoop);
}
function setChip(id, cls, text) {
  const el = $(id);
  el.className = 'chip ' + cls;
  if (text != null) el.textContent = text;
}
function updateNumbers(now) {
  $('vLon').textContent = lonLabel(cur.lon);
  const ll = latLabel(cur.lat);
  $('vLatDir').textContent = ll.dir;
  $('vLat').textContent = ll.val;
  $('pkAcc').textContent = peaks.accel.toFixed(2);
  $('pkBrk').textContent = Math.abs(peaks.brake).toFixed(2);
  $('pkL').textContent = peaks.left.toFixed(2);
  $('pkR').textContent = Math.abs(peaks.right).toFixed(2);
  $('pkC').textContent = peaks.combined.toFixed(2);
  const gpsFresh = gpsInfo.at && now - gpsInfo.at < 3000;
  $('vSpd').textContent = gpsFresh && gpsInfo.v != null ? (gpsInfo.v * 3.6).toFixed(0) : '--';
  $('recTime').textContent = recorder.active ? fmtDur(recorder.elapsed) : '--';

  // 状態の小札
  const mOk = motion.running && now - lastSampleWall < 1000;
  setChip('chipMotion', mOk ? 'ok' : motion.running ? 'bad' : '', mOk && rateEst ? `G ${rateEst.toFixed(0)}Hz` : 'G');
  if (gpsInfo.err && !gpsFresh) setChip('chipGps', 'bad', 'GPS ×');
  else if (gpsFresh) {
    const acc = gpsInfo.acc != null ? `±${gpsInfo.acc.toFixed(0)}m` : '';
    setChip('chipGps', gpsInfo.acc != null && gpsInfo.acc <= 10 ? 'ok' : 'warn', `GPS ${acc}`);
  } else setChip('chipGps', motion.running ? 'warn' : '', 'GPS');
  setChip(
    'chipWake',
    wakeState === 'on' ? 'ok' : wakeState === 'off' ? '' : 'warn',
    wakeState === 'on' ? '画面ON' : wakeState === 'off' ? '画面ON' : '画面ON ×',
  );
}

// ---------------- Service Worker（オフライン起動・版の入れ替え） ----------------
let swStatus = '準備中';
function setupSW() {
  if (!('serviceWorker' in navigator)) {
    swStatus = 'この環境では使えません';
    return;
  }
  let hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) {
      // はじめての取り込み完了（読み込み直す必要なし）
      hadController = true;
      swStatus = '準備完了';
      return;
    }
    // 新しい版に切り替わった → 読み込み直す（記録中なら止めてから）
    if (recorder.active) {
      pendingReload = true;
      addNoticeOnce('update', 'info', '新しい版があります。記録を止めると切り替わります。');
    } else {
      location.reload();
    }
  });
  navigator.serviceWorker
    .register('./sw.js')
    .then((reg) => {
      if (navigator.serviceWorker.controller) swStatus = '準備完了';
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update().catch(() => {});
      });
    })
    .catch(() => {
      swStatus = '登録できませんでした';
    });
}

// ---------------- 起動 ----------------
function boot() {
  const lastVer = load('vmk.lastVersion', null);
  if (lastVer && lastVer !== VERSION) setTimeout(() => toast(`v${VERSION} に更新しました`), 500);
  save('vmk.lastVersion', VERSION);
  if (!settings.safetyOk) openSheet('sheetSafety');
  rebuildFrame();
  setMode(settings.mode === 'launch' ? 'launch' : 'g');
  updateNotices();
  updateRecButton();
  resizeCanvas();
  requestAnimationFrame(frameLoop);
  setupSW();
}
boot();

// テスト用（自動テストから状態を覗く）
window.__vmk = { get frame() { return frame; }, get cur() { return cur; }, peaks, recorder, settings, launch, get lastResult() { return lastResult; } };
