// 記録 → CSV 文字列（画面に依存しない → 自動テストできる）
//
// 1 行 = 加速度センサーの 1 回分（iPhone では約 60 回／秒）。
// GPS の値は「その時点で最新の GPS の値」を入れる（gps_new=1 の行で GPS が更新された）。

export const CSV_COLUMNS = [
  't_s', // 記録開始からの経過時間（秒）
  'time_iso', // 時刻（端末の時刻帯）
  'long_G', // 前後 G（前＋）フィルタ前
  'lat_G', // 横 G（左＋）フィルタ前
  'long_G_filt', // 前後 G フィルタ後（画面表示と同じ）
  'lat_G_filt', // 横 G フィルタ後
  'speed_kmh', // GPS 速度
  'speed_src', // gps＝GPS が出した速度、calc＝位置の差から計算
  'lat_deg', // 緯度
  'lon_deg', // 経度
  'gps_acc_m', // GPS の水平精度（m）
  'gps_fix_ms', // GPS の測位時刻（1970 年からのミリ秒）
  'gps_new', // この行で GPS が更新されたら 1
];

// 行の配列の並び（記録時もこの順で保存する）
// [t, lonG, latG, lonGf, latGf, speedKmh, src, latDeg, lonDeg, accM, fixMs, gpsNew]

function pad(n, w = 2) {
  return String(n).padStart(w, '0');
}

// 端末の時刻帯つき ISO 形式（例 2026-12-01T17:30:05.123+09:00）
export function localIso(ms) {
  const d = new Date(ms);
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const oa = Math.abs(off);
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}` +
    `${sign}${pad(Math.floor(oa / 60))}:${pad(oa % 60)}`
  );
}

function num(v, digits) {
  return v == null || !Number.isFinite(v) ? '' : v.toFixed(digits);
}

export function rowToCsv(startEpochMs, r) {
  const [t, lonG, latG, lonGf, latGf, spd, src, la, lo, acc, fix, gnew] = r;
  return [
    num(t, 3),
    localIso(startEpochMs + t * 1000),
    num(lonG, 4),
    num(latG, 4),
    num(lonGf, 4),
    num(latGf, 4),
    num(spd, 2),
    src || '',
    num(la, 7),
    num(lo, 7),
    num(acc, 1),
    fix == null ? '' : String(Math.round(fix)),
    gnew ? '1' : '0',
  ].join(',');
}

// record：{ startedAt: エポック ms }、rows：行の配列
export function toCsv(record, rows) {
  const lines = [CSV_COLUMNS.join(',')];
  for (const r of rows) lines.push(rowToCsv(record.startedAt, r));
  return lines.join('\r\n') + '\r\n';
}

// ファイル名：vmk_20261201_173005.csv
export function csvFileName(record) {
  const d = new Date(record.startedAt);
  return (
    `vmk_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.csv`
  );
}
